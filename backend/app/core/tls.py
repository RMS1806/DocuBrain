"""
Encrypted connections to the database and to Redis that also check who is at the other end.
Encryption alone doesn't stop someone in between from posing as the server.
"""

import re
import ssl
from pathlib import Path

import certifi

# Supabase signs its database certificates itself. This is its published root certificate:
# https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
_SUPABASE_CA = Path(__file__).parent.parent / "certs" / "supabase-root-2021.crt"


def database_ca(host: str) -> str:
    """The certificate file that vouches for this database host."""
    is_supabase = host.lower().endswith((".supabase.com", ".supabase.co"))
    return str(_SUPABASE_CA) if is_supabase else certifi.where()


def database_ssl_context(host: str) -> ssl.SSLContext:
    return ssl.create_default_context(cafile=database_ca(host))


def verified_redis_url(url: str) -> str:
    """Celery wants the certificate check spelled out in a rediss:// address."""
    if not url.startswith("rediss://"):
        return url
    url = re.sub(r"([?&])ssl_cert_reqs=[^&]*&?", r"\1", url).rstrip("?&")
    return f"{url}{'&' if '?' in url else '?'}ssl_cert_reqs=CERT_REQUIRED"
