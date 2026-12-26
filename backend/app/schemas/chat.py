from typing import List
from pydantic import BaseModel, ConfigDict, Field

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


class SendMessageResponse(BaseModel):
    message: ChatMessageResponse
    ai_message: ChatMessageResponse
    sources: List[str] = []
