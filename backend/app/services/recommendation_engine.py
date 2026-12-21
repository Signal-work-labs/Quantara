"""
Recommendation Engine

Implements the final recommendation scoring algorithm:
    Final Score = (0.4 * Research Score) +
                  (0.3 * Signal Score) +
                  (0.2 * Risk Alignment Score) +
                  (0.1 * Macro Fit Score)

Filters stocks by user risk band and ranks top N recommendations.
"""

from dataclasses import dataclass

from app.core.logging import get_logger

logger = get_logger(__name__)


@dataclass
class RecommendationScore:
    """Individual recommendation score components."""

    research_score: float
    signal_score: float
    risk_alignment_score: float
    macro_fit_score: float
    final_score: float


@dataclass
class StockRecommendation:
    """Complete stock recommendation."""

    ticker: str
    scores: RecommendationScore
    explanation: str
    reasoning_metadata: dict
    rank: int


def signal_score(signals: list[tuple[float, dict | None]]) -> float:
    """0-100 with 50 neutral, from (strength, data) pairs of a stock's signals.

    A signal's strength is its size, not its direction: insider and institutional signals only fire
    on net buying (bullish); others carry it in data ("direction", or the sign of a sentiment change
    or earnings surprise).
    """
    if not signals:
        return 50.0
    def bearish(data: dict) -> bool:
        return data.get("direction") == "bearish" or data.get("sentiment_change", 0) < 0 or data.get("surprise_pct", 0) < 0

    signed = [-strength if bearish(data or {}) else strength for strength, data in signals]
    return min(max(50 + sum(signed) / len(signed) / 2, 0.0), 100.0)


class RecommendationEngine:
    """Recommendation scoring and ranking engine."""

    # Component weights
    WEIGHTS = {
        "research": 0.4,
        "signal": 0.3,
        "risk_alignment": 0.2,
        "macro_fit": 0.1,
    }

    def calculate_risk_alignment_score(
        self,
        stock_risk_score: float,
        user_risk_level: str,
        user_volatility_tolerance: float,
    ) -> float:
        """
        Calculate how well stock risk aligns with user profile.

        Args:
            stock_risk_score: Stock's risk score (0-100)
            user_risk_level: User's risk level (Conservative/Moderate/Aggressive)
            user_volatility_tolerance: User's volatility tolerance (0-100)

        Returns:
            Alignment score (0-100, higher = better alignment)
        """
        # Define user risk bands
        risk_bands = {
            "Conservative": (0, 33),
            "Moderate": (34, 66),
            "Aggressive": (67, 100),
        }

        min_risk, max_risk = risk_bands.get(user_risk_level, (0, 100))

        # Check if stock is in user's risk band
        base_score: float = 100.0
        if min_risk <= stock_risk_score <= max_risk:
            # Perfect alignment
            base_score = 100.0
        else:
            # Calculate distance from band
            if stock_risk_score < min_risk:
                distance = min_risk - stock_risk_score
            else:
                distance = stock_risk_score - max_risk

            # Penalize based on distance
            base_score = float(max(0, 100 - (distance * 2)))

        # Adjust by volatility tolerance
        volatility_factor = user_volatility_tolerance / 100
        adjusted_score = base_score * (0.7 + (volatility_factor * 0.3))

        return min(max(adjusted_score, 0), 100)

    def calculate_macro_fit_score(
        self,
        sector: str,
        current_market_regime: str = "neutral",
    ) -> float:
        """
        Calculate macro environment fit score.

        Args:
            sector: Stock sector
            current_market_regime: Current market regime (bull/bear/neutral)

        Returns:
            Macro fit score (0-100)
        """
        # Simplified sector rotation logic
        # In production, this would use actual macro indicators

        sector_scores = {
            "bull": {
                "Technology": 80,
                "Consumer Discretionary": 75,
                "Financials": 70,
                "Industrials": 65,
                "Energy": 60,
                "Materials": 60,
                "Healthcare": 55,
                "Consumer Staples": 50,
                "Utilities": 45,
                "Real Estate": 50,
            },
            "bear": {
                "Utilities": 80,
                "Consumer Staples": 75,
                "Healthcare": 70,
                "Real Estate": 60,
                "Financials": 50,
                "Industrials": 45,
                "Materials": 45,
                "Energy": 50,
                "Technology": 40,
                "Consumer Discretionary": 35,
            },
            "neutral": dict.fromkeys(["Technology", "Healthcare", "Financials", "Energy", "Utilities", "Consumer Staples", "Consumer Discretionary", "Industrials", "Materials", "Real Estate"], 50),
        }

        regime_scores = sector_scores.get(current_market_regime, sector_scores["neutral"])
        return regime_scores.get(sector, 50)

    def calculate_final_score(
        self,
        research_score: float,
        signal_score: float,
        risk_alignment_score: float,
        macro_fit_score: float,
    ) -> float:
        """
        Calculate final recommendation score.

        Args:
            research_score: Research outlook, confidence-weighted (0 bearish - 100 bullish)
            signal_score: Signal strength score (0-100)
            risk_alignment_score: Risk alignment score (0-100)
            macro_fit_score: Macro fit score (0-100)

        Returns:
            Final score (0-100)
        """
        final = (
            self.WEIGHTS["research"] * research_score
            + self.WEIGHTS["signal"] * signal_score
            + self.WEIGHTS["risk_alignment"] * risk_alignment_score
            + self.WEIGHTS["macro_fit"] * macro_fit_score
        )

        return min(max(final, 0), 100)

    def generate_explanation(
        self,
        ticker: str,
        scores: RecommendationScore,
        sector: str,
        user_risk_level: str,
    ) -> str:
        """
        Generate human-readable recommendation explanation.

        Args:
            ticker: Stock ticker
            scores: Recommendation scores
            sector: Stock sector
            user_risk_level: User's risk level

        Returns:
            Explanation text
        """
        explanation = (
            f"{ticker} is recommended with a score of {scores.final_score:.1f}/100. "
            f"This recommendation is based on the research outlook ({scores.research_score:.1f}), "
            f"positive market signals ({scores.signal_score:.1f}), "
            f"good alignment with your {user_risk_level} risk profile ({scores.risk_alignment_score:.1f}), "
            f"and favorable macro conditions for {sector} ({scores.macro_fit_score:.1f})."
        )

        return explanation

    # Final-score cut-offs for the plain-language verdict on the stock page
    # Verdict rules on the components, not the blended score: with signals usually neutral and
    # risk fit similar across stocks, the blend only spans ~50-70 and can't separate Buy from Hold.
    BULLISH_OUTLOOK = 65.0
    BEARISH_OUTLOOK = 40.0
    GOOD_FIT = 60.0
    POOR_FIT = 40.0
    BEARISH_SIGNALS = 30.0
    NOT_BEARISH_SIGNALS = 45.0
    _COMPONENT_LABELS = {
        "research_score": "research outlook",
        "signal_score": "market signals",
        "risk_alignment_score": "fit with your risk profile",
        "macro_fit_score": "sector fit in the current market",
    }

    def verdict(self, scores: RecommendationScore) -> tuple[str, list[str]]:
        """Buy / Hold / Avoid, with the three components that moved the score most.

        Avoid: bearish outlook, far outside the user's risk band, clearly bearish signals, or riskier
        than the user's profile with no bullish case to justify it.
        Buy: bullish outlook that fits the user's risk, without bearish signals. Otherwise Hold.
        """
        if (
            scores.research_score < self.BEARISH_OUTLOOK
            or scores.risk_alignment_score < self.POOR_FIT
            or scores.signal_score < self.BEARISH_SIGNALS
            or (scores.risk_alignment_score < self.GOOD_FIT and scores.research_score < 50)
        ):
            label = "Avoid"
        elif (
            scores.research_score >= self.BULLISH_OUTLOOK
            and scores.risk_alignment_score >= self.GOOD_FIT
            and scores.signal_score >= self.NOT_BEARISH_SIGNALS
        ):
            label = "Buy"
        else:
            label = "Hold"
        r, f, sig = scores.research_score, scores.risk_alignment_score, scores.signal_score
        # First line: the rule that decided it, in the same numbers the cut-offs use, so a Hold beside "positive"
        # figures doesn't read as a contradiction. It names the parts it uses; the rest follow by weight.
        if label == "Avoid":
            if r < self.BEARISH_OUTLOOK:
                why, used = f"Avoid: the research outlook is bearish ({r:.0f}/100, below {self.BEARISH_OUTLOOK:.0f})", {"research_score"}
            elif f < self.POOR_FIT:
                why, used = f"Avoid: its risk is far from your profile (fit {f:.0f}/100, below {self.POOR_FIT:.0f})", {"risk_alignment_score"}
            elif sig < self.BEARISH_SIGNALS:
                why, used = f"Avoid: market signals are clearly negative ({sig:.0f}/100, below {self.BEARISH_SIGNALS:.0f})", {"signal_score"}
            else:
                why, used = (f"Avoid: riskier than your profile (fit {f:.0f}/100) without a positive outlook to make up for it "
                             f"({r:.0f}/100)"), {"risk_alignment_score", "research_score"}
        elif label == "Buy":
            why, used = (f"Buy: research outlook {r:.0f}/100 (a Buy needs {self.BULLISH_OUTLOOK:.0f}+), risk fit {f:.0f}/100 "
                         f"({self.GOOD_FIT:.0f}+) and no negative signals"), {"research_score", "risk_alignment_score", "signal_score"}
        else:
            short = [(k, text) for k, ok, text in (
                ("research_score", r >= self.BULLISH_OUTLOOK, f"research outlook {r:.0f}/100, a Buy needs {self.BULLISH_OUTLOOK:.0f}+"),
                ("risk_alignment_score", f >= self.GOOD_FIT, f"risk fit {f:.0f}/100, a Buy needs {self.GOOD_FIT:.0f}+"),
                ("signal_score", sig >= self.NOT_BEARISH_SIGNALS, f"market signals {sig:.0f}/100, a Buy needs {self.NOT_BEARISH_SIGNALS:.0f}+"),
            ) if not ok]
            why, used = ("Not a Buy yet: " + "; ".join(t for _, t in short) if short else "Hold"), {k for k, _ in short}
        parts = {k: getattr(scores, k) for k in self._COMPONENT_LABELS if k not in used}
        # Distance from a neutral 50, weighted by how much each part counts in the final score
        weight = {"research_score": "research", "signal_score": "signal",
                  "risk_alignment_score": "risk_alignment", "macro_fit_score": "macro_fit"}
        ranked = sorted(parts, key=lambda k: abs(parts[k] - 50) * self.WEIGHTS[weight[k]], reverse=True)
        reasons = [why] + [f"{self._word(k, parts[k])} {self._COMPONENT_LABELS[k]} ({parts[k]:.0f}/100)" for k in ranked[:2]]
        return label, reasons

    def _word(self, part: str, v: float) -> str:
        """A part's word, cut where the verdict's rules cut, so the words and the call agree."""
        if part == "research_score":
            return ("Bullish" if v >= self.BULLISH_OUTLOOK else "Mildly positive" if v >= 50
                    else "Neutral" if v >= self.BEARISH_OUTLOOK else "Bearish")
        if part == "risk_alignment_score":
            return "Good" if v >= self.GOOD_FIT else "Partial" if v >= self.POOR_FIT else "Poor"
        if part == "signal_score":
            return ("Positive" if v >= 55 else "Neutral" if v >= self.NOT_BEARISH_SIGNALS
                    else "Negative" if v >= self.BEARISH_SIGNALS else "Clearly negative")
        return "Good" if v >= 60 else "Poor" if v < 40 else "Average"

    def filter_by_risk_band(
        self,
        stocks: list[dict],
        user_risk_level: str,
    ) -> list[dict]:
        """
        Filter stocks by user's risk band.

        Args:
            stocks: List of stock data dictionaries
            user_risk_level: User's risk level

        Returns:
            Filtered list of stocks
        """
        risk_bands = {
            "Conservative": (0, 33),
            "Moderate": (34, 66),
            "Aggressive": (67, 100),
        }

        min_risk, max_risk = risk_bands.get(user_risk_level, (0, 100))

        filtered = [
            stock for stock in stocks if min_risk <= stock.get("risk_score", 50) <= max_risk
        ]

        logger.info(
            f"Filtered {len(stocks)} stocks to {len(filtered)} " f"for {user_risk_level} risk level"
        )

        return filtered

    def rank_recommendations(
        self,
        stocks: list[dict],
        user_risk_level: str,
        user_volatility_tolerance: float,
        top_n: int = 10,
    ) -> list[StockRecommendation]:
        """
        Rank stocks and return top N recommendations.

        Args:
            stocks: List of stock data with scores
            user_risk_level: User's risk level
            user_volatility_tolerance: User's volatility tolerance
            top_n: Number of top recommendations to return

        Returns:
            List of ranked recommendations
        """
        logger.info(f"Ranking {len(stocks)} stocks for recommendations")

        recommendations = []

        for stock in stocks:
            # Calculate risk alignment
            risk_alignment = self.calculate_risk_alignment_score(
                stock.get("risk_score", 50),
                user_risk_level,
                user_volatility_tolerance,
            )

            # Calculate macro fit
            macro_fit = self.calculate_macro_fit_score(stock.get("sector", "Unknown"))

            # Calculate final score
            final_score = self.calculate_final_score(
                stock.get("research_score", 50),
                stock.get("signal_score", 50),
                risk_alignment,
                macro_fit,
            )

            scores = RecommendationScore(
                research_score=stock.get("research_score", 50),
                signal_score=stock.get("signal_score", 50),
                risk_alignment_score=risk_alignment,
                macro_fit_score=macro_fit,
                final_score=final_score,
            )

            explanation = self.generate_explanation(
                stock["ticker"],
                scores,
                stock.get("sector", "Unknown"),
                user_risk_level,
            )

            recommendations.append(
                StockRecommendation(
                    ticker=stock["ticker"],
                    scores=scores,
                    explanation=explanation,
                    reasoning_metadata={
                        "risk_score": stock.get("risk_score"),
                        "research_score": scores.research_score,
                        "signal_score": scores.signal_score,
                        "risk_alignment_score": scores.risk_alignment_score,
                        "macro_fit_score": scores.macro_fit_score,
                        "user_risk_level": user_risk_level,
                        "stock_sector": stock.get("sector"),
                        "score_weights": self.WEIGHTS.copy(),
                    },
                    rank=0,  # Will be set after sorting
                )
            )

        # Sort by final score
        recommendations.sort(key=lambda x: x.scores.final_score, reverse=True)

        # Assign ranks
        for i, rec in enumerate(recommendations[:top_n], 1):
            rec.rank = i

        logger.info(f"Generated top {top_n} recommendations")

        return recommendations[:top_n]
