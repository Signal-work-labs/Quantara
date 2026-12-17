# Quantara Backend

**Risk-Intelligent Investment Research System**

A production-grade FastAPI backend for financial intelligence and investment research, featuring deterministic risk scoring, LLM-powered analysis, and personalized recommendations.

## 🏗️ Architecture

### Tech Stack

- **Language**: Python 3.11+
- **Framework**: FastAPI (async)
- **ORM**: SQLAlchemy (async)
- **Database**: PostgreSQL 15+
- **Cache**: Redis 7+
- **AI**: OpenAI GPT-4o + LangGraph
- **Package Manager**: UV (not pip/poetry)
- **Migrations**: Alembic
- **Testing**: pytest + pytest-asyncio
- **Containerization**: Docker + docker-compose

### Core Components

1. **Risk Engine** - Deterministic Python-only risk scoring (0-100 scale)
2. **Research Engine** - Structured financial analysis pipeline
3. **LLM Orchestrator** - LangGraph state machine with strict schema validation
4. **Signal Engine** - Market signal detection (earnings, institutional buying, etc.)
5. **Recommendation Engine** - Multi-component scoring and ranking

## 🚀 Quick Start

### Prerequisites

- Python 3.11+
- Docker & docker-compose
- UV package manager
- OpenAI API key

### Installation

```bash
# Install UV if not already installed
curl -LsSf https://astral.sh/uv/install.sh | sh

# Install dependencies
make install

# Copy environment template
cp .env.example .env

# Edit .env and add your API keys
# Required: SECRET_KEY, OPENAI_API_KEY, DATABASE_URL
```

### Running with Docker (Recommended)

```bash
# Start all services (PostgreSQL, Redis, Backend)
make docker-up

# View logs
make docker-logs

# Stop services
make docker-down
```

The API will be available at `http://localhost:8000`

### Running Locally

```bash
# Start PostgreSQL and Redis
docker-compose up -d postgres redis

# Run migrations
make upgrade

# Start development server
make dev
```

## 📚 API Documentation

Once running, visit:
- **Swagger UI**: http://localhost:8000/docs
- **ReDoc**: http://localhost:8000/redoc

### Key Endpoints

#### Authentication
- `POST /api/v1/auth/login` - Login and get JWT token
- `POST /api/v1/auth/register` - Register new user

#### User Management
- `GET /api/v1/users/me` - Get current user profile
- `POST /api/v1/users/risk-profile` - Update risk profile

#### Research & Analysis
- `GET /api/v1/stocks/{ticker}/research` - Get research report
- `GET /api/v1/stocks/{ticker}/risk` - Get risk analysis

#### Recommendations
- `GET /api/v1/recommendations` - Get personalized recommendations

#### Signals
- `GET /api/v1/signals` - Get market signals

#### Portfolio
- `POST /api/v1/portfolio/simulate` - Run portfolio simulation

#### Audit
- `GET /api/v1/audit/logs` - Get audit logs

## 🧪 Testing

```bash
# Run all tests
make test

# Run with coverage
make test-cov

# Run specific test file
uv run pytest app/tests/test_risk_engine.py -v
```

## 🔧 Development

### Code Quality

```bash
# Format code
make format

# Lint code
make lint
```

### Database Migrations

```bash
# Create new migration
make migrate msg="description of changes"

# Apply migrations
make upgrade

# Rollback one migration
make downgrade
```

### Project Structure

```
backend/
├── app/
│   ├── main.py                 # FastAPI application
│   ├── core/                   # Core configuration
│   │   ├── config.py          # Settings
│   │   ├── security.py        # Auth & security
│   │   ├── logging.py         # Structured logging
│   │   ├── database.py        # DB connection
│   │   └── dependencies.py    # FastAPI dependencies
│   ├── api/v1/                # API endpoints
│   │   ├── auth.py
│   │   ├── users.py
│   │   ├── research.py
│   │   ├── risk.py
│   │   ├── recommendations.py
│   │   ├── signals.py
│   │   ├── portfolio.py
│   │   └── audit.py
│   ├── services/              # Business logic
│   │   ├── risk_engine.py
│   │   ├── research_engine.py
│   │   ├── llm_orchestrator.py
│   │   ├── signal_engine.py
│   │   └── recommendation_engine.py
│   ├── models/                # SQLAlchemy models
│   ├── schemas/               # Pydantic schemas
│   ├── repositories/          # Data access layer
│   └── tests/                 # Test suite
├── alembic/                   # Database migrations
├── docker-compose.yml
├── Dockerfile
├── pyproject.toml            # UV dependencies
└── Makefile
```

## 🔐 Security

- JWT authentication with bcrypt password hashing
- Role-based access control
- Rate limiting
- Prompt injection mitigation
- Full AI reasoning logging in audit logs
- Secure environment variable management

## 🎯 Risk Engine

The risk engine uses a deterministic algorithm:

```
Risk Score = (0.2 × volatility) +
             (0.15 × beta) +
             (0.2 × leverage) +
             (0.15 × earnings_stability) +
             (0.1 × sector_risk) +
             (0.2 × valuation_risk)
```

**Risk Levels:**
- Conservative: 0-33
- Moderate: 34-66
- Aggressive: 67-100

## 🤖 LLM Orchestration

Uses LangGraph state machine with:
- Strict system prompts
- JSON-only output
- Schema validation with retry logic
- Timeout protection
- Comprehensive logging
- No hallucinated numeric data

## 📊 Recommendation Algorithm

```
Final Score = (0.4 × Research Score) +
              (0.3 × Signal Score) +
              (0.2 × Risk Alignment) +
              (0.1 × Macro Fit)
```

Filters stocks by user risk band and ranks top N.

## 🔄 Background Tasks

- Nightly risk recomputation
- Research refresh
- Signal ingestion
- Embedding updates

## 📝 Environment Variables

See `.env.example` for all required variables:

- `SECRET_KEY` - JWT secret (required)
- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_URL` - Redis connection string
- `OPENAI_API_KEY` - OpenAI API key (required)
- `CORS_ORIGINS` - Allowed CORS origins

## 🐳 Docker

The Docker setup includes:
- **PostgreSQL 15** - Main database
- **Redis 7** - Rate limiting
- **Backend** - FastAPI application

All services include health checks and automatic restarts.

## 📈 Monitoring

- Structured JSON logging (production)
- Pretty console logging (development)
- Request/response logging
- AI reasoning audit trail

## 🤝 Contributing

1. Follow existing code structure
2. Write tests for new features
3. Run linting and formatting before committing
4. Update documentation as needed

## 📄 License

Proprietary - All rights reserved

## 🆘 Support

For issues or questions, please contact the development team.

---

**Built with ❤️ for intelligent investment research**

### Approved data exports (optional)

The existing market refresh worker can ingest two read-only files. With both
settings unset, sources are unchanged. Use only data you're authorized to
store and display. Deploy the Alembic migration before enabling the stock feed.
Write replacement files to a temporary sibling, then rename them atomically.
Mount the directory read-only into the backend when running in Docker.

- `STOCK_FUNDAMENTALS_FILE`: JSON with `version: 1` and `rows`. Each row has a
  tracked `ticker` (exact NSE/BSE listing key) and `metrics`. An example with
  fictional values:

  ```json
  {
    "version": 1,
    "rows": [{
      "ticker": "DEMO.NS",
      "metrics": {
        "roe_pct": {"value": 24, "as_of": "2026-09-30", "source": "Example filing", "source_url": "https://example.com/filing", "basis": "consolidated"}
      }
    }]
  }
  ```

  Supported keys live in `app/providers/stock_fundamentals.py`. Percentages
  are percentage points (24 means 24%), D/E and P/E are ratios. Do not mix
  standalone and consolidated inputs in a row. Effective dates must come from
  the actual observation, never the export date. Each included ticker replaces
  its previous set of inputs; omitted tickers keep their last set, aging
  normally. Unreadable/invalid files leave existing values alone. The stock
  page and fundamental filters use these inputs for Indian listings in this
  mode, without filling holes from Yahoo. Market inputs expire after seven
  days, promoter change after 150 days and filing-derived ratios after 460 days.
  The verdict needs at least four usable metrics.
- `FUND_NAV_FILE`: UTF-8 semicolon-delimited AMFI-format file from an approved
  source. Include scheme code, correct plan and option, NAV, and NAV date.
  Older rows cannot roll back a scheme's NAV. This does not change holdings
  or historical NAV sources.

These adapters do not sign up for paid data or download vendor data. Quotes,
historical prices, research reports, and the separate personalized AI
recommendation ranking still use the existing pipeline.

### Browser-session protection and optional device passkeys

An API access or refresh token is accepted only with its matching, independent
HttpOnly browser-session cookie. Deploying this change signs out sessions
issued by older builds. Integrations using only bearer tokens must migrate to
an explicitly scoped integration scheme; don't disable the browser check.
In production the separate cookie is Secure and host-only. This protects
against theft of one token, not a compromised browser or theft of both the
token and its matching cookie.

Set `PASSKEY_ORIGIN` to the exact HTTPS app origin without a trailing slash,
then apply the database migration. HTTP localhost is allowed only outside
production. Enroll under Account → Device passkeys with the current password
and a fresh authenticator code. A user can then choose a verified device
passkey after entering their password. Existing authenticator codes and
recovery codes still work; disabling two-factor removes enrolled passkeys.
The browser can use a supported fingerprint, face or device PIN; Quantara
receives only a signed WebAuthn proof. This protects sign-in, not every app
resume. Test an installed app on a real Android/iOS device before enabling.

## Release checks

Password reset uses the account email only. Configure SMTP in staging and
confirm the correct recipient and the same response for unknown addresses.
A password reset revokes existing sessions without removing an enrolled
second factor. If a user loses both their second factor and recovery codes,
the operator must verify their identity through a separate recovery process.

Shared filings are read-only for signed-in users. Exchange ingestion still
adds evidence. Review any historic manually linked evidence before relying
on it again, and do not re-enable arbitrary user URL ingestion without
approved sources and a network-level outbound policy.

Before promoting a release: require green CI; review dependency and secret
scan results; use two test accounts to verify isolation; verify TLS, actual
token/cookie behavior and passkeys on staging; exercise recovery and rollback.
A passing test or scan is evidence for its scope, not a security guarantee.

Stock alerts use recent source-dated observations only. Delayed quotes remain
last-known values. Fund ranking requires same-scheme history ending on the
stored NAV date with matching value (within source rounding), and a NAV no
more than four calendar days old. Unknown legacy returns are not ranked until
recomputed. Peer metrics compare returns dated to the same NAV day. Dates
reflect observations, not when the worker fetched a response.
