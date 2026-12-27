from typing import List
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.common import UTCDateTime


class ChatSessionResponse(BaseModel):
    id: int
    title: str
    created_at: UTCDateTime

    model_config = ConfigDict(from_attributes=True)


class ChatMessageResponse(BaseModel):
    id: int
    session_id: int
    role: str
    content: str
    sources: List[str] | None = None
    created_at: UTCDateTime

    model_config = ConfigDict(from_attributes=True)


class SendMessageRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=4000)

    @field_validator("content")
    @classmethod
    def _storable(cls, value: str) -> str:
        value = value.replace("\x00", "").strip()  # Postgres can't store NUL
        if not value:
            raise ValueError("Please type a question.")
        return value
