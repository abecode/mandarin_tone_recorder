"""Read-only summaries of what one account has done on the site."""

from dataclasses import dataclass, field
from datetime import datetime

from django.db.models import Count, Q, QuerySet, Sum, Value
from django.db.models.functions import Least

from mandarin_tone_recorder.accounts.models import User
from mandarin_tone_recorder.practice.models import (
    PracticeAttempt,
    PracticeDeck,
    PracticeHintEvent,
    PracticeSession,
)
from mandarin_tone_recorder.practice.services import generate_character_pinyin
from mandarin_tone_recorder.recordings.models import RecordingAttempt


# A prompt left open in a background tab should not count as hours of reading.
MAX_COUNTED_ATTEMPT_MS = 5 * 60 * 1000
TOP_CHARACTER_COUNT = 8
RECENT_SESSION_COUNT = 5


@dataclass(frozen=True)
class AccountStats:
    """Practice and study activity for one user."""

    sessions_started: int = 0
    sessions_completed: int = 0
    sentences_read: int = 0
    sentences_without_hints: int = 0
    reading_seconds: int = 0
    character_lookups: int = 0
    sentence_reveals: int = 0
    decks_created: int = 0
    study_recordings: int = 0
    last_practiced_at: datetime | None = None
    top_characters: list[dict[str, object]] = field(default_factory=list)
    recent_sessions: list[PracticeSession] = field(default_factory=list)

    @property
    def has_practice(self) -> bool:
        return self.sessions_started > 0

    @property
    def reading_time(self) -> str:
        """Reading time as a short label such as "45 min" or "2 h 5 min"."""
        minutes = round(self.reading_seconds / 60)
        if minutes < 1:
            return "<1 min"
        hours, rest = divmod(minutes, 60)
        if not hours:
            return f"{minutes} min"
        return f"{hours} h {rest} min" if rest else f"{hours} h"


def _recent_sessions(sessions: QuerySet[PracticeSession]) -> list[PracticeSession]:
    return list(
        sessions.select_related("deck")
        .annotate(
            sentences_read=Count(
                "attempts",
                filter=Q(attempts__completed_at__isnull=False),
            )
        )
        .order_by("-started_at", "-id")[:RECENT_SESSION_COUNT]
    )


def account_stats(user: User) -> AccountStats:
    """Summarize one user's practice sessions, hints, decks and study recordings."""
    sessions = PracticeSession.objects.filter(user=user)
    completed_attempts = PracticeAttempt.objects.filter(
        session__user=user,
        completed_at__isnull=False,
    )
    hints = PracticeHintEvent.objects.filter(attempt__session__user=user)

    session_counts = sessions.aggregate(
        started=Count("id"),
        completed=Count("id", filter=Q(finished_at__isnull=False)),
    )
    attempt_totals = completed_attempts.aggregate(
        reading_ms=Sum(Least("response_time_ms", Value(MAX_COUNTED_ATTEMPT_MS))),
    )
    hint_counts = hints.aggregate(
        characters=Count(
            "id",
            filter=Q(hint_type=PracticeHintEvent.HintType.CHARACTER_PINYIN),
        ),
        sentences=Count(
            "id",
            filter=Q(hint_type=PracticeHintEvent.HintType.SENTENCE_PINYIN),
        ),
    )
    top_characters = [
        {**row, "pinyin": generate_character_pinyin(row["character"])}
        for row in hints.filter(
            hint_type=PracticeHintEvent.HintType.CHARACTER_PINYIN,
        )
        .exclude(character="")
        .values("character")
        .annotate(lookups=Count("id"))
        .order_by("-lookups", "character")[:TOP_CHARACTER_COUNT]
    ]
    last_attempt = completed_attempts.order_by("-completed_at").first()

    return AccountStats(
        sessions_started=session_counts["started"],
        sessions_completed=session_counts["completed"],
        sentences_read=completed_attempts.count(),
        sentences_without_hints=completed_attempts.filter(
            hint_events__isnull=True
        ).count(),
        reading_seconds=round((attempt_totals["reading_ms"] or 0) / 1000),
        character_lookups=hint_counts["characters"],
        sentence_reveals=hint_counts["sentences"],
        decks_created=PracticeDeck.objects.filter(user=user).count(),
        study_recordings=RecordingAttempt.objects.filter(
            session__enrollment__participant__user=user,
            status=RecordingAttempt.Status.ACCEPTED,
        ).count(),
        last_practiced_at=last_attempt.completed_at if last_attempt else None,
        top_characters=top_characters,
        recent_sessions=_recent_sessions(sessions),
    )
