"""Text of an earnings filing (NSE/BSE/company IR): a PDF, a call recording, or a page linking either.

Many Indian companies post the earnings call as an MP3 before (or instead of) a PDF transcript,
so audio is transcribed with OpenAI speech-to-text.
"""

import asyncio
import io
import ipaddress
import re
import socket
from pathlib import PurePosixPath
from urllib.parse import quote, urljoin, urlparse

import httpx
from openai import AsyncOpenAI, OpenAIError
from pypdf import PdfReader

from app.core.config import settings

# OpenAI's per-file transcription limit. shortcut: longer or high-bitrate recordings are refused, not split; split with ffmpeg if that becomes common
MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
FILING_MAX_CHARS = 30_000  # same budget as SEC earnings releases
TRANSCRIBE_MODEL = "whisper-1"  # handles a full hour-long call; gpt-4o-transcribe caps output length
# Spellings Whisper otherwise garbles on Indian earnings calls ("F by 27" for FY27)
TRANSCRIBE_HINT = "Indian company earnings call: FY26, FY27, Q1, Q2, H1, EBITDA, PAT, crore, lakh, YoY, QoQ, CAGR."
AUDIO_SUFFIXES = {".mp3", ".m4a", ".wav", ".aac", ".ogg", ".mp4", ".mpeg", ".mpga", ".webm"}
_LINK = re.compile(r"""(?:href|src)\s*=\s*["']([^"']+)["']""", re.I)
_CALL_WORDS = re.compile(r"transcript|concall|call|audio|recording", re.I)


class FilingError(ValueError):
    """The URL can't be used; the message is safe to show the user."""


async def _public_addresses(url: httpx.URL) -> tuple[str, ...]:
    """Resolve all routes before connecting; only ordinary public HTTPS is permitted."""
    if url.scheme != "https" or not url.host or url.port not in (None, 443) or url.userinfo:
        raise FilingError("Use an https:// link to the PDF")
    try:
        async with asyncio.timeout(5):
            infos = await asyncio.get_running_loop().getaddrinfo(
                url.raw_host.decode("ascii"), 443, type=socket.SOCK_STREAM
            )
    except (OSError, TimeoutError, ValueError) as e:
        raise FilingError("Couldn't resolve the filing host") from e
    addresses = []
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        if (
            not address.is_global or address.is_multicast or address.is_reserved
            or (isinstance(address, ipaddress.IPv6Address) and address.is_site_local)
        ):
            raise FilingError("That host is not a public address")
        addresses.append(str(address))
    if not addresses:
        raise FilingError("Couldn't resolve the filing host")
    return tuple(dict.fromkeys(addresses))


async def _download(
    url: str, *, allowed_hosts: frozenset[str] | None = None, max_bytes: int = MAX_DOWNLOAD_BYTES
) -> tuple[bytes, str, str]:
    """Connect to the approved IP; retain the real hostname for TLS and HTTP."""
    try:
        async with asyncio.timeout(45):  # covers DNS, connect, every redirect and streaming
            for _ in range(4):
                source = httpx.URL(url)
                if allowed_hosts is not None and source.host not in allowed_hosts:
                    raise FilingError("The filing host is not approved")
                addresses = await _public_addresses(source)
                host = source.raw_host.decode("ascii")
                # A separate client per hop prevents TLS connection reuse across distinct
                # hostnames with the same address. Ignore proxy variables for this boundary.
                async with httpx.AsyncClient(
                    timeout=10.0, trust_env=False, follow_redirects=False,
                    headers={"User-Agent": "Quantara/1.0", "Accept-Encoding": "identity"},
                ) as client:
                    next_url = None
                    for address in addresses:
                        # httpcore uses this extension for SNI *and* hostname verification.
                        # The URL authority used by the network transport is the validated IP.
                        pinned = source.copy_with(host=address)
                        try:
                            async with client.stream(
                                "GET",
                                pinned,
                                headers={"Host": source.netloc.decode("ascii")},
                                extensions={"sni_hostname": host},
                            ) as response:
                                if response.is_redirect:
                                    location = response.headers.get("location")
                                    if not location:
                                        raise FilingError("Redirect has no destination")
                                    # Resolve relative locations against the logical origin, not the IP.
                                    try:
                                        next_url = urljoin(str(source), location)
                                    except ValueError as e:
                                        raise FilingError("Invalid redirect destination") from e
                                    break
                                if response.status_code != 200:
                                    raise FilingError(f"The server returned HTTP {response.status_code}")
                                if response.headers.get("content-encoding", "identity").lower() != "identity":
                                    raise FilingError("The server returned unsupported compression")
                                size = response.headers.get("content-length")
                                if size and (not size.isascii() or not size.isdecimal() or len(size) > 16
                                             or int(size) > max_bytes):
                                    raise FilingError("Invalid or oversized filing body")
                                contents = bytearray()
                                async for part in response.aiter_bytes(chunk_size=65536):
                                    if len(contents) + len(part) > max_bytes:
                                        raise FilingError("The filing body exceeds the download limit")
                                    contents.extend(part)
                                return bytes(contents), response.headers.get("content-type", "").lower(), str(source)
                        except (httpx.ConnectError, httpx.ConnectTimeout):
                            continue  # another already validated IPv4/IPv6 address can still work
                    if next_url is None:
                        raise FilingError("Couldn't connect to the filing host")
                    url = next_url
    except (TimeoutError, httpx.HTTPError, httpx.InvalidURL) as e:
        raise FilingError("Couldn't download the filing") from e
    raise FilingError("Too many redirects")


def newest_call_link(html: str, page_url: str) -> str | None:
    """First transcript PDF or call recording on a company page; IR pages list the newest first."""
    for href in _LINK.findall(html):
        absolute = urljoin(page_url, href.strip())
        path = urlparse(absolute).path
        suffix = PurePosixPath(path).suffix.lower()
        if (suffix == ".pdf" or suffix in AUDIO_SUFFIXES) and _CALL_WORDS.search(path):
            return quote(absolute, safe=":/?#[]@!$&'()*+,;=%~")  # file names often contain spaces
    return None


async def _transcribe(audio: bytes, filename: str) -> str:
    try:
        result = await AsyncOpenAI(api_key=settings.openai_api_key).audio.transcriptions.create(
            model=TRANSCRIBE_MODEL, file=(filename, audio), prompt=TRANSCRIBE_HINT
        )
    except OpenAIError as e:
        raise FilingError("Couldn't transcribe that recording") from e
    return result.text


async def fetch_filing_text(url: str, follow_page: bool = True) -> str:
    """Text of the PDF, recording or linked call at `url`, capped at FILING_MAX_CHARS. Raises FilingError."""
    body, content_type, final_url = await _download(url)
    suffix = PurePosixPath(urlparse(final_url).path).suffix.lower()

    if not body.startswith(b"%PDF"):
        if content_type.startswith("audio/") or suffix in AUDIO_SUFFIXES:
            text = " ".join((await _transcribe(body, PurePosixPath(urlparse(final_url).path).name or "call.mp3")).split())
            if len(text) < 500:
                raise FilingError("The recording has almost no speech")
            return text[:FILING_MAX_CHARS]
        if "html" in content_type or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
            link = newest_call_link(body.decode("utf-8", "replace"), final_url) if follow_page else None
            if link is None:
                raise FilingError("That page has no transcript PDF or call recording")
            return await fetch_filing_text(link, follow_page=False)
        raise FilingError("That link is not a PDF or a call recording")
    try:
        text = await asyncio.to_thread(_pdf_text, bytes(body))
    except Exception as e:
        raise FilingError("Couldn't read that PDF") from e
    if len(text) < 500:
        raise FilingError("The PDF has almost no text (it may be a scanned image)")
    return text


def _pdf_text(data: bytes) -> str:
    text = ""
    for page in PdfReader(io.BytesIO(data)).pages:
        text += (page.extract_text() or "") + "\n"
        if len(text) >= FILING_MAX_CHARS:
            break
    return " ".join(text.split())[:FILING_MAX_CHARS]
