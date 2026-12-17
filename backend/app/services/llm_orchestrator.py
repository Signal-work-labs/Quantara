"""
LLM Orchestrator using LangGraph State Machine

This module implements a structured LLM orchestration layer with:
- Strict system prompts with isolation
- JSON-only output enforcement
- Schema validation with retry logic
- Timeout protection
- Comprehensive logging
- No hallucinated numeric data allowed
"""

import asyncio
from typing import Any, TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import settings
from app.core.logging import get_logger
from app.providers.transcript import TranscriptChunk

logger = get_logger(__name__)


class AnalysisState(TypedDict, total=False):
    """State for the analysis workflow."""

    ticker: str
    raw_data: dict[str, Any]
    computed_metrics: dict[str, Any]
    risk_classification: dict[str, Any]
    structured_analysis: dict[str, Any]
    validation_errors: list[str]
    retry_count: int
    final_output: dict[str, Any] | None
    db: AsyncSession | None
    openai_api_key: str | None
    sec_user_agent: str | None
    transcripts: list[dict[str, Any]]
    transcript_chunks: list[TranscriptChunk]
    qualitative_excerpts: list[dict[str, Any]]


class StructuredAnalysisSchema(BaseModel):
    """Pydantic schema for structured analysis output."""

    ticker: str = Field(..., description="Stock ticker symbol")
    summary: str = Field(..., description="Executive summary of analysis")
    key_insights: list[str] = Field(..., description="Key insights from analysis")
    strengths: list[str] = Field(..., description="Company strengths")
    weaknesses: list[str] = Field(..., description="Company weaknesses")
    opportunities: list[str] = Field(..., description="Market opportunities")
    threats: list[str] = Field(..., description="Market threats")
    confidence_score: float = Field(..., ge=0, le=100, description="Confidence in analysis")
    outlook_score: float = Field(..., ge=0, le=100, description="0 clearly bearish, 50 neutral, 100 clearly bullish")


PROMPT_HISTORY_POINTS = 5


def prompt_raw_data(raw: dict[str, Any]) -> dict[str, Any]:
    """raw_data as the model sees it: no price table, the last few annual values per metric.

    SEC company facts hold every value reported since ~2008, and the price DataFrame is ~250 rows;
    pasted whole they push a US stock's prompt past the model's context (AAPL: ~400k chars).
    """
    history = {
        name: [
            {"end": r.get("end"), "val": r.get("val")}
            for r in [r for r in records if r.get("form") == "10-K"][-PROMPT_HISTORY_POINTS:]
        ]
        for name, records in (raw.get("historical_metrics") or {}).items()
    }
    return {
        **{k: v for k, v in raw.items() if k not in ("price_df", "historical_metrics", "transcripts")},
        "annual_history": history,
    }


def research_score(outlook: float | None, confidence: float | None) -> float | None:
    """The stock's research score: the outlook, pulled toward neutral (50) by low confidence.

    A bullish read on thin data shouldn't rank like a bullish read on complete data.
    """
    if outlook is None or confidence is None:
        return None
    return 50 + (outlook - 50) * confidence / 100


async def run_risk_pipeline(db: AsyncSession, ticker: str, sec_user_agent: str | None) -> AnalysisState:
    """Retrieve data, compute metrics and run the deterministic risk engine (no LLM call).

    Never raises for missing data: check `has_price_history` before trusting the score.
    """
    orchestrator = LLMOrchestrator()
    state: AnalysisState = {
        "ticker": ticker.upper(),
        "raw_data": {},
        "computed_metrics": {},
        "risk_classification": {},
        "structured_analysis": {},
        "validation_errors": [],
        "retry_count": 0,
        "final_output": None,
        "db": db,
        "openai_api_key": None,
        "sec_user_agent": sec_user_agent,
    }
    state = await orchestrator._retrieve_data(state)
    state = await orchestrator._compute_metrics(state)
    return await orchestrator._risk_classification(state)


def has_price_history(state: AnalysisState) -> bool:
    """True when the risk score was computed from real price history, not volatility defaults."""
    df = state.get("raw_data", {}).get("price_df")
    return df is not None and not df.empty


class LLMOrchestrator:
    """LLM orchestration using LangGraph state machine."""

    MAX_RETRIES = 3
    TIMEOUT_SECONDS = 30

    def __init__(self) -> None:
        """Initialize the LLM orchestrator."""
        self.llm = ChatOpenAI(
            model=settings.openai_model,
            temperature=settings.openai_temperature,
            max_tokens=settings.openai_max_tokens,
            api_key=settings.openai_api_key,
            timeout=self.TIMEOUT_SECONDS,
            # JSON mode: otherwise the model often wraps the answer in a ```json fence
            model_kwargs={"response_format": {"type": "json_object"}},
        )

        # Build the state graph
        self.workflow = self._build_workflow()
        self.sec_provider: Any = None  # Lazy init in retrieve_data if needed or here

    def _get_sec_provider(self, user_agent: str | None = None) -> Any:
        """Lazy initialization of SEC provider."""
        from app.providers.sec import SECProvider

        if user_agent:
            return SECProvider(user_agent=user_agent)
        if not self.sec_provider:
            self.sec_provider = SECProvider()
        return self.sec_provider

    def _build_workflow(self) -> Any:
        """Build the LangGraph workflow."""
        workflow = StateGraph(AnalysisState)

        # Add nodes
        workflow.add_node("retrieve_data", self._retrieve_data)
        workflow.add_node("compute_metrics", self._compute_metrics)
        workflow.add_node("risk_classification", self._risk_classification)
        workflow.add_node("process_transcripts_rag", self._process_transcripts_rag)
        workflow.add_node("generate_analysis", self._generate_structured_analysis)
        workflow.add_node("validate_schema", self._validate_schema)
        workflow.add_node("store_result", self._store_result)

        # Define edges
        workflow.set_entry_point("retrieve_data")
        workflow.add_edge("retrieve_data", "compute_metrics")
        workflow.add_edge("compute_metrics", "risk_classification")
        workflow.add_edge("risk_classification", "process_transcripts_rag")
        workflow.add_edge("process_transcripts_rag", "generate_analysis")
        workflow.add_edge("generate_analysis", "validate_schema")

        # Conditional edge for validation
        workflow.add_conditional_edges(
            "validate_schema",
            self._should_retry,
            {
                "retry": "generate_analysis",
                "store": "store_result",
                "fail": END,
            },
        )

        workflow.add_edge("store_result", END)

        return workflow.compile()

    async def _retrieve_data(self, state: AnalysisState) -> AnalysisState:
        """Retrieve structured financial data."""
        logger.info(f"Retrieving data for {state['ticker']}")

        # Use SEC provider
        sec = self._get_sec_provider(state.get("sec_user_agent"))
        raw_facts = await sec.fetch_company_facts(state["ticker"])

        if raw_facts:
            metrics = sec.extract_metrics(raw_facts)
            latest = sec.get_latest_metrics(metrics)

            state["raw_data"] = {
                "ticker": state["ticker"],
                "financials": latest,
                "historical_metrics": metrics,
                "source": "SEC EDGAR",
            }
            logger.info(f"Successfully retrieved SEC data for {state['ticker']}")
        else:
            # Non-US listings (NSE .NS / BSE .BO) have no SEC filings; use Yahoo statements instead
            from app.providers.yahoo import YahooFinanceProvider

            yahoo = YahooFinanceProvider()
            metrics = await yahoo.get_fundamentals(state["ticker"])
            has_data = any(metrics.values())
            if not has_data:
                logger.warning(f"No fundamentals found for {state['ticker']} on SEC or Yahoo")
            ticker_upper = state["ticker"].upper()
            exchange = (
                "NSE"
                if ticker_upper.endswith(".NS")
                else "BSE"
                if ticker_upper.endswith(".BO")
                else None
            )
            state["raw_data"] = {
                "ticker": state["ticker"],
                "financials": {
                    k: next((r["val"] for r in reversed(v) if r["form"] == "10-K"), None)
                    for k, v in metrics.items()
                },
                "historical_metrics": metrics,
                "source": (f"Yahoo Finance ({exchange})" if exchange else "Yahoo Finance")
                if has_data
                else "unavailable",
                "transcripts": [],
                "news": [],
            }

        return state

    async def _compute_metrics(self, state: AnalysisState) -> AnalysisState:
        """Compute financial metrics."""
        ticker = state["ticker"]
        logger.info(f"Computing metrics for {ticker}")

        # 1. Fetch 1 year of daily historical data for the ticker and its home market's index from Yahoo Finance.
        # Indian prices are stamped in IST and the S&P 500's in New York time, so they never align: beta needs ^NSEI.
        from app.providers.yahoo import YahooFinanceProvider

        yahoo = YahooFinanceProvider()

        from datetime import timedelta

        end_dt = utcnow()
        start_dt = end_dt - timedelta(days=365)
        start_date_str = start_dt.strftime("%Y-%m-%d")
        end_date_str = end_dt.strftime("%Y-%m-%d")

        try:
            df = await yahoo.get_historical_data(
                ticker, start_date=start_date_str, end_date=end_date_str
            )
            benchmark = "^NSEI" if ticker.upper().endswith((".NS", ".BO")) else "^GSPC"
            benchmark_df = await yahoo.get_historical_data(
                benchmark, start_date=start_date_str, end_date=end_date_str
            )
            yahoo_metrics = yahoo.compute_metrics(df, benchmark_df)
            state["raw_data"]["price_df"] = df
        except Exception as e:
            logger.error(f"Error getting Yahoo Finance metrics for {ticker}: {e}")
            yahoo_metrics = {}
            state["raw_data"]["price_df"] = None

        # 2. Fetch yfinance info in a thread pool to avoid blocking
        import yfinance as yf

        def fetch_yf_info() -> dict[str, Any]:
            try:
                s = yf.Ticker(ticker)
                return dict(s.info)
            except Exception as ex:
                logger.error(f"Error fetching yfinance info for {ticker}: {ex}")
                return {}

        info = await asyncio.to_thread(fetch_yf_info)

        # Store in raw_data for risk_classification node and Stock DB record
        from app.services.price_service import YAHOO_SECTORS

        sector = info.get("sector")  # Yahoo's names, mapped to the app's like the price job does
        state["raw_data"]["sector"] = YAHOO_SECTORS.get(sector, sector) if sector else None
        state["raw_data"]["pe_ratio"] = info.get("trailingPE") or info.get("forwardPE")
        state["raw_data"]["price_to_book"] = info.get("priceToBook")
        state["raw_data"]["price_to_sales"] = info.get("priceToSalesTrailing12Months")
        state["raw_data"]["market_cap"] = info.get("marketCap")
        state["raw_data"]["price"] = (
            info.get("currentPrice") or info.get("regularMarketPrice") or info.get("previousClose")
        )

        # 3. Compute metrics from SEC EDGAR data
        financials = state.get("raw_data", {}).get("financials", {})
        latest_rev = financials.get("revenue")
        latest_net_inc = financials.get("net_income")
        latest_assets = financials.get("total_assets")
        latest_debt = financials.get("total_debt")

        # Compute revenue growth from historical annual revenue facts
        rev_list = state.get("raw_data", {}).get("historical_metrics", {}).get("revenue", [])
        annual_revenues = [r for r in rev_list if r.get("form") == "10-K"]
        if len(annual_revenues) < 2:
            annual_revenues = rev_list

        revenue_growth = 0.0
        if len(annual_revenues) >= 2:
            latest_val = annual_revenues[-1]["val"]
            prev_val = annual_revenues[-2]["val"]
            if prev_val and prev_val != 0:
                revenue_growth = (latest_val - prev_val) / prev_val

        # Profit Margin
        profit_margin = 0.0
        if latest_rev and latest_rev != 0 and latest_net_inc is not None:
            profit_margin = latest_net_inc / latest_rev

        # Return on Equity (ROE)
        roe = 0.0
        if latest_net_inc is not None and latest_assets:
            equity = latest_assets - (latest_debt or 0)
            if equity <= 0:
                equity = latest_assets
            if equity != 0:
                roe = latest_net_inc / equity

        state["computed_metrics"] = {
            "revenue_growth": float(revenue_growth),
            "profit_margin": float(profit_margin),
            "roe": float(roe),
            "historical_volatility": yahoo_metrics.get("historical_volatility"),
            "max_drawdown": yahoo_metrics.get("max_drawdown"),
            "total_return": yahoo_metrics.get("total_return"),
            "beta": yahoo_metrics.get("beta"),
        }

        return state

    async def _risk_classification(self, state: AnalysisState) -> AnalysisState:
        """Classify risk using risk engine."""
        ticker = state["ticker"]
        logger.info(f"Classifying risk for {ticker}")

        from app.services.risk_engine import RiskEngine

        engine = RiskEngine()

        computed = state.get("computed_metrics", {})
        financials = state.get("raw_data", {}).get("financials", {})

        # Use computed or default metrics
        volatility = computed.get("historical_volatility")
        if volatility is None or volatility == 0.0:
            volatility = 0.25
        beta = computed.get("beta")
        if beta is None:
            beta = 1.0

        # D/E only from reported debt and stockholders' equity; unknown is not "no debt"
        latest_debt = financials.get("total_debt")
        latest_equity = financials.get("total_equity")
        known_de: float | None = (
            latest_debt / latest_equity
            if latest_debt is not None and latest_equity and latest_equity > 0
            else None
        )
        state.setdefault("computed_metrics", {})["debt_to_equity"] = known_de
        # Neutral placeholder when unknown; the risk API reports it in assumed_inputs
        debt_to_equity = known_de if known_de is not None else 0.5

        # Compute quarterly earnings volatility
        net_inc_list = [
            r["val"]
            for r in state.get("raw_data", {}).get("historical_metrics", {}).get("net_income", [])
        ]
        if len(net_inc_list) >= 2:
            import numpy as np

            mean_val = np.mean(np.abs(net_inc_list))
            earnings_volatility = float(np.std(net_inc_list) / mean_val) if mean_val > 0 else 0.0
        else:
            earnings_volatility = 0.15

        # Compute consecutive profitable quarters
        net_inc_quarters = [
            r
            for r in state.get("raw_data", {}).get("historical_metrics", {}).get("net_income", [])
            if r.get("form") == "10-Q"
        ]
        if not net_inc_quarters:
            net_inc_quarters = (
                state.get("raw_data", {}).get("historical_metrics", {}).get("net_income", [])
            )

        consecutive_profitable_quarters = 0
        for r in reversed(net_inc_quarters):
            if r["val"] > 0:
                consecutive_profitable_quarters += 1
            else:
                break
        if consecutive_profitable_quarters == 0 and any(r["val"] > 0 for r in net_inc_quarters):
            consecutive_profitable_quarters = 4

        # Get sector & valuation ratios
        raw_data = state.get("raw_data", {})
        sector = raw_data.get("sector")

        # Fallback sector check from database
        db = state.get("db")
        if (not sector or sector == "Unknown") and db is not None:
            from sqlalchemy import select

            from app.models.stock import Stock

            stmt = select(Stock).where(Stock.ticker == ticker)
            res = await db.execute(stmt)
            stock = res.scalar_one_or_none()
            if stock and stock.sector:
                sector = stock.sector
        if not sector:
            sector = "Unknown"  # neutral sector risk (50); "Technology" would add tech's 65 to any stock

        pe_ratio = raw_data.get("pe_ratio")
        price_to_book = raw_data.get("price_to_book")
        price_to_sales = raw_data.get("price_to_sales")

        analysis = engine.analyze_stock_risk(
            ticker=ticker,
            historical_volatility=volatility,
            beta=beta,
            debt_to_equity=debt_to_equity,
            earnings_volatility=earnings_volatility,
            consecutive_profitable_quarters=consecutive_profitable_quarters,
            sector=sector,
            pe_ratio=pe_ratio,
            price_to_book=price_to_book,
            price_to_sales=price_to_sales,
            max_drawdown=computed.get("max_drawdown"),
        )

        drawdown_val, drawdown_series = engine.generate_drawdown_series(
            df=state.get("raw_data", {}).get("price_df"),
            historical_volatility=volatility,
            overall_risk_score=float(analysis.overall_risk_score),
            max_drawdown=computed.get("max_drawdown"),
        )

        state["risk_classification"] = {
            "risk_score": float(analysis.overall_risk_score),
            "risk_level": analysis.risk_level.value,
            "components": {
                "volatility_score": float(analysis.components.volatility_score),
                "beta_score": float(analysis.components.beta_score),
                "leverage_score": float(analysis.components.leverage_score),
                "earnings_stability_score": float(analysis.components.earnings_stability_score),
                "sector_risk_score": float(analysis.components.sector_risk_score),
                "valuation_risk_score": float(analysis.components.valuation_risk_score),
            },
            "risk_band": analysis.risk_band,
            "explanation": analysis.explanation,
            "max_drawdown": float(drawdown_val),
            "drawdown_series": drawdown_series,
        }

        return state

    async def _process_transcripts_rag(self, state: AnalysisState) -> AnalysisState:
        """
        Ingest earnings call transcripts, generate chunk embeddings, and retrieve top-K excerpts.
        """
        ticker = state["ticker"]
        logger.info(f"Processing transcript RAG qualitative embeddings for {ticker}")

        from app.providers.transcript import TranscriptProvider

        provider = TranscriptProvider(openai_api_key=state.get("openai_api_key"))

        try:
            # 1. Ingest transcript
            filing = None
            db = state.get("db")
            if db is not None:
                from sqlalchemy import select

                from app.models.stock import Stock

                filing = (
                    await db.execute(select(Stock).where(Stock.ticker == ticker.upper()))
                ).scalar_one_or_none()
            transcript_data = await provider.fetch_transcript(
                ticker, sec_user_agent=state.get("sec_user_agent"), filing=filing
            )
            if transcript_data is None:
                logger.info(f"No earnings transcript available for {ticker}; skipping RAG")
                state["transcripts"] = []
                state["transcript_chunks"] = []
                state["qualitative_excerpts"] = []
                return state
            # Not copied into raw_data: the prompt pastes raw_data whole, and a full transcript can
            # exceed the model's context (NVDA: 195k tokens). The top-K excerpts below carry it.
            state["transcripts"] = [transcript_data]

            # 2. Chunk transcript into semantic passages
            chunks = provider.chunk_transcript(transcript_data, chunk_size=500, chunk_overlap=100)
            state["transcript_chunks"] = chunks

            # 3. Formulate qualitative semantic query based on company and risk profile
            risk_band = state.get("risk_classification", {}).get("risk_band", "balanced")
            query = (
                f"{ticker} revenue growth drivers, operating margin trajectory, capital expenditures, "
                f"customer demand guidance, supply chain constraints, competitive risks, and {risk_band} outlook"
            )

            # 4. Embed chunks and query in one call so both share the same vector space
            texts = [c["text"] for c in chunks]
            embeddings = await provider.generate_embeddings(
                texts + [query], openai_api_key=state.get("openai_api_key")
            )

            # 5. Retrieve top-K relevant qualitative excerpts
            top_excerpts = provider.retrieve_top_k(
                query=query,
                chunks=chunks,
                chunk_embeddings=embeddings[:-1],
                k=3,
                query_embedding=embeddings[-1],
            )
            state["qualitative_excerpts"] = top_excerpts
            logger.info(
                f"Successfully retrieved {len(top_excerpts)} top-K transcript excerpts for {ticker}"
            )

        except Exception as e:
            logger.error(f"Error in transcript RAG processing for {ticker}: {e}", exc_info=True)
            state["transcripts"] = []
            state["transcript_chunks"] = []
            state["qualitative_excerpts"] = []

        return state

    async def _generate_structured_analysis(self, state: AnalysisState) -> AnalysisState:
        """Generate structured analysis using LLM."""
        logger.info(f"Generating analysis for {state['ticker']}")

        # Build strict system prompt
        system_prompt = """You are a financial analyst AI. Your task is to analyze the provided data and generate a structured analysis.

CRITICAL RULES:
1. Output ONLY valid JSON matching the exact schema provided
2. Do NOT hallucinate or invent numeric data
3. Base all insights on the provided data only
4. If data is missing, acknowledge it in your analysis
5. Provide confidence scores based on data completeness
6. Synthesize executive commentary and qualitative excerpts into key insights, strengths, and risks
7. outlook_score is your overall view of the stock from this data, weighing growth, profitability,
   valuation, balance sheet, recent price trend and risks: 0 = clearly bearish, 50 = neutral or mixed,
   100 = clearly bullish. It is independent of confidence_score; do not default to 50 when the data
   points one way. Use the whole range, for example: a long price decline with weak or unstable
   earnings 10-30; deteriorating fundamentals or stretched valuation 30-45; mixed signals 45-55;
   solid profitable business at a fair price 60-75; strong growth, margins and balance sheet with
   reasonable valuation 75-90.

Output must be valid JSON matching this schema:
{
    "ticker": "string",
    "summary": "string",
    "key_insights": ["string"],
    "strengths": ["string"],
    "weaknesses": ["string"],
    "opportunities": ["string"],
    "threats": ["string"],
    "confidence_score": float (0-100),
    "outlook_score": float (0-100)
}"""

        # Format qualitative excerpts
        qualitative_text = ""
        excerpts = state.get("qualitative_excerpts", [])
        if excerpts:
            qualitative_text = "\n".join(
                f"- [{e.get('section', 'General').upper()}] (Similarity: {e.get('similarity_score', 0):.2f}): {e.get('text', '')}"
                for e in excerpts
            )
        else:
            qualitative_text = "No direct qualitative transcripts available."

        # Build context from state
        context = f"""
Ticker: {state["ticker"]}

Raw Data:
{prompt_raw_data(state.get("raw_data") or {})}

Computed Metrics:
{state.get("computed_metrics", {})}

Risk Classification:
{state.get("risk_classification", {})}

Qualitative Earnings Call & MD&A Excerpts (Retrieved via Semantic Vector Search):
{qualitative_text}

Generate a structured analysis based on this data.
"""

        try:
            # Call LLM
            messages = [
                SystemMessage(content=system_prompt),
                HumanMessage(content=context),
            ]

            llm = self.llm
            if state.get("openai_api_key"):
                llm = ChatOpenAI(
                    model=settings.openai_model,
                    temperature=settings.openai_temperature,
                    max_tokens=settings.openai_max_tokens,
                    api_key=state["openai_api_key"],
                    timeout=self.TIMEOUT_SECONDS,
                    model_kwargs={"response_format": {"type": "json_object"}},
                )
            # Async: a sync call after the async embeddings request fails TLS (bad record mac)
            # and would block the event loop for the whole LLM round-trip.
            response = await llm.ainvoke(messages)

            # Log prompt and response
            logger.info(
                "LLM invocation",
                extra={
                    "ticker": state["ticker"],
                    "prompt_length": len(context),
                    "response_length": len(response.content),
                },
            )

            # Parse JSON response
            import json

            analysis = json.loads(str(response.content))
            state["structured_analysis"] = analysis

        except Exception as e:
            logger.error(f"Error generating analysis: {e}")
            state["validation_errors"].append(str(e))

        return state

    def _validate_schema(self, state: AnalysisState) -> AnalysisState:
        """Validate output against Pydantic schema."""
        logger.info(f"Validating schema for {state['ticker']}")

        try:
            # Validate using Pydantic
            validated = StructuredAnalysisSchema(**state["structured_analysis"])
            state["final_output"] = validated.model_dump()
            state["validation_errors"] = []

            logger.info(f"Schema validation successful for {state['ticker']}")

        except Exception as e:
            logger.warning(f"Schema validation failed: {e}")
            state["validation_errors"].append(str(e))
            state["retry_count"] = state.get("retry_count", 0) + 1

        return state

    def _should_retry(self, state: AnalysisState) -> str:
        """Determine if we should retry generation."""
        if not state["validation_errors"]:
            return "store"

        if state.get("retry_count", 0) >= self.MAX_RETRIES:
            logger.error(f"Max retries exceeded for {state['ticker']}")
            return "fail"

        logger.info(f"Retrying generation for {state['ticker']}")
        return "retry"

    async def _store_result(self, state: AnalysisState) -> AnalysisState:
        """Store the final result."""
        ticker = state["ticker"]
        logger.info(f"Storing result for {ticker}")

        db = state.get("db")
        if db is not None:
            from sqlalchemy import select

            from app.models.research import ResearchReport
            from app.models.stock import Stock

            # Upsert Stock record
            stmt = select(Stock).where(Stock.ticker == ticker)
            result = await db.execute(stmt)
            stock = result.scalar_one_or_none()

            risk_classification = state.get("risk_classification", {})
            risk_score = risk_classification.get("risk_score")
            final_output = state.get("final_output") or {}
            score = research_score(final_output.get("outlook_score"), final_output.get("confidence_score"))

            sector = state.get("raw_data", {}).get("sector") or (
                stock.sector if stock else "Technology"
            )

            # Extract additional fields
            pe_ratio = state.get("raw_data", {}).get("pe_ratio")
            beta = state.get("computed_metrics", {}).get("beta")
            raw_mcap = state.get("raw_data", {}).get("market_cap")
            raw_price = state.get("raw_data", {}).get("price")

            def to_float(val: Any) -> float | None:
                try:
                    return float(val) if val else None
                except (TypeError, ValueError):
                    return None

            market_cap_val = to_float(raw_mcap)
            price_val = to_float(raw_price)

            if not stock:
                stock = Stock(
                    ticker=ticker,
                    name=ticker,
                    sector=sector,
                    risk_score=risk_score,
                    research_score=score,
                    pe_ratio=pe_ratio,
                    beta=beta,
                    market_cap=market_cap_val,
                    price=price_val,
                )
                db.add(stock)
            else:
                stock.risk_score = risk_score
                stock.research_score = score
                if sector and sector != "Unknown":
                    stock.sector = sector
                stock.pe_ratio = pe_ratio
                stock.beta = beta
                stock.market_cap = market_cap_val
                # Research has no authoritative trade timestamp. Never replace a dated market quote.
                if stock.price_updated_at is None and price_val is not None:
                    stock.price = price_val

            await db.commit()

            # Upsert ResearchReport record
            report_output = state.get("final_output")
            if report_output:
                if (
                    state.get("qualitative_excerpts")
                    and "qualitative_excerpts" not in report_output
                ):
                    report_output["qualitative_excerpts"] = state["qualitative_excerpts"]

                vector_id = (
                    f"emb_{ticker}_{utcnow().strftime('%Y%m%d%H%M%S')}"
                    if state.get("qualitative_excerpts")
                    else None
                )

                stmt_report = select(ResearchReport).where(ResearchReport.ticker == ticker)
                result_report = await db.execute(stmt_report)
                report = result_report.scalar_one_or_none()

                if report:
                    report.structured_json = report_output
                    report.confidence_score = report_output.get("confidence_score", 0.0)
                    report.summary = report_output.get("summary")
                    if vector_id:
                        report.vector_embedding_id = vector_id
                    report.version += 1
                    report.updated_at = utcnow()
                else:
                    report = ResearchReport(
                        ticker=ticker,
                        structured_json=report_output,
                        confidence_score=report_output.get("confidence_score", 0.0),
                        summary=report_output.get("summary"),
                        vector_embedding_id=vector_id,
                        version=1,
                    )
                    db.add(report)

                await db.commit()
                logger.info(f"Successfully stored research report for {ticker} in database")

        return state

    async def analyze_stock(
        self,
        ticker: str,
        db: AsyncSession | None = None,
        openai_api_key: str | None = None,
        sec_user_agent: str | None = None,
    ) -> dict[str, Any] | None:
        """
        Run complete analysis workflow for a stock.

        Args:
            ticker: Stock ticker symbol
            db: Database session
            openai_api_key: Optional OpenAI API key override
            sec_user_agent: Optional SEC User Agent override

        Returns:
            Structured analysis or None if failed
        """
        logger.info(f"Starting analysis workflow for {ticker}")

        # Initialize state
        initial_state: AnalysisState = {
            "ticker": ticker,
            "raw_data": {},
            "computed_metrics": {},
            "risk_classification": {},
            "structured_analysis": {},
            "validation_errors": [],
            "retry_count": 0,
            "final_output": None,
            "db": db,
            "openai_api_key": openai_api_key,
            "sec_user_agent": sec_user_agent,
            "transcripts": [],
            "transcript_chunks": [],
            "qualitative_excerpts": [],
        }

        try:
            # Run workflow
            final_state = await self.workflow.ainvoke(initial_state)

            if final_state["final_output"]:
                logger.info(f"Analysis workflow completed successfully for {ticker}")
                return final_state["final_output"]  # type: ignore[no-any-return]
            else:
                logger.error(f"Analysis workflow failed for {ticker}")
                return None

        except Exception as e:
            logger.error(f"Analysis workflow error for {ticker}: {e}")
            return None
