"""Types shared by the response schemas."""

from datetime import datetime, timezone
from typing import Annotated

from pydantic import Field, PlainSerializer


def _to_utc_iso(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# The database stores naive UTC timestamps. Sent without a zone, browsers read them as
# *local* time — 5½ hours off in India, and on the wrong day near midnight.
UTCDateTime = Annotated[datetime, PlainSerializer(_to_utc_iso, return_type=str, when_used="json")]

# A row number. Bounded by the column's size, or the database rejects it with an error.
RowId = Annotated[int, Field(ge=0, le=2**31 - 1)]
