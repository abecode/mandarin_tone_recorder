"""Tests for the application shell, sign-in and the account page."""

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from mandarin_tone_recorder.accounts.models import User
from mandarin_tone_recorder.accounts.services import (
    MAX_COUNTED_ATTEMPT_MS,
    AccountStats,
    account_stats,
)
from mandarin_tone_recorder.experiments.models import (
    BaseSyllable,
    Enrollment,
    Experiment,
    Stimulus,
)
from mandarin_tone_recorder.participants.models import Participant
from mandarin_tone_recorder.practice.models import (
    PracticeAttempt,
    PracticeDeck,
    PracticeHintEvent,
    PracticeSession,
)
from mandarin_tone_recorder.recordings.models import (
    RecordingAttempt,
    RecordingSession,
)


class AuthenticationFlowTests(TestCase):
    def test_home_page_offers_login_to_anonymous_users(self) -> None:
        response = self.client.get(reverse("home"))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "Mandarin Pronunciation Study")
        self.assertContains(response, reverse("participants:consent"), count=1)
        self.assertContains(response, reverse("practice:landing"), count=1)
        self.assertContains(response, reverse("accounts:login"), count=1)
        self.assertContains(response, reverse("accounts:signup"), count=1)
        self.assertContains(response, "Hugging Face")
        self.assertContains(response, "self-hosted")
        self.assertContains(response, "Log in")
        self.assertContains(response, "Sign up")

    def test_signup_creates_user_and_logs_them_in(self) -> None:
        response = self.client.post(
            reverse("accounts:signup"),
            {
                "username": "new-user",
                "email": "new@example.com",
                "password1": "correct-horse-battery-staple",
                "password2": "correct-horse-battery-staple",
            },
            follow=True,
        )

        self.assertRedirects(response, reverse("home"))
        user = User.objects.get(username="new-user")
        self.assertEqual(user.email, "new@example.com")
        self.assertContains(response, "Mandarin Pronunciation Study")
        self.assertContains(response, reverse("participants:consent"), count=1)
        self.assertContains(response, reverse("practice:landing"), count=1)

    def test_signup_rejects_duplicate_email(self) -> None:
        User.objects.create_user(
            username="existing-user",
            email="taken@example.com",
            password="correct-horse-battery-staple",
        )

        response = self.client.post(
            reverse("accounts:signup"),
            {
                "username": "new-user",
                "email": "taken@example.com",
                "password1": "correct-horse-battery-staple",
                "password2": "correct-horse-battery-staple",
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "User with this Email already exists")
        self.assertFalse(User.objects.filter(username="new-user").exists())

    def test_user_can_log_in_and_reach_authenticated_home(self) -> None:
        User.objects.create_user(
            username="test-user",
            email="test@example.com",
            password="correct-horse-battery-staple",
        )

        response = self.client.post(
            reverse("accounts:login"),
            {
                "username": "test-user",
                "password": "correct-horse-battery-staple",
            },
            follow=True,
        )

        self.assertRedirects(response, reverse("home"))
        self.assertContains(response, "Mandarin Pronunciation Study")
        self.assertContains(response, reverse("participants:consent"), count=1)
        self.assertContains(response, reverse("practice:landing"), count=1)


class AccountPageTests(TestCase):
    def setUp(self) -> None:
        self.user = User.objects.create_user(
            username="reader",
            email="reader@example.com",
            password="correct-horse-battery-staple",
        )

    def practice_deck(self, *, owner: User | None, title: str = "Greetings") -> PracticeDeck:
        deck = PracticeDeck.objects.create(
            user=owner,
            title=title,
            source_text="你好。\n谢谢你。",
        )
        deck.items.create(prompt_text="你好。", pinyin_text="ni3 hao3 。", sort_order=1)
        deck.items.create(
            prompt_text="谢谢你。",
            pinyin_text="xie4 xie5 ni3 。",
            sort_order=2,
        )
        return deck

    def read_sentence(
        self,
        session: PracticeSession,
        *,
        item_index: int,
        response_time_ms: int,
        looked_up: str = "",
        revealed_sentence: bool = False,
    ) -> PracticeAttempt:
        attempt = PracticeAttempt.objects.create(
            session=session,
            item=session.deck.items.all()[item_index],
            completed_at=timezone.now(),
            response_time_ms=response_time_ms,
        )
        for index, character in enumerate(looked_up):
            attempt.hint_events.create(
                hint_type=PracticeHintEvent.HintType.CHARACTER_PINYIN,
                character=character,
                character_index=index,
            )
        if revealed_sentence:
            attempt.hint_events.create(
                hint_type=PracticeHintEvent.HintType.SENTENCE_PINYIN,
            )
        return attempt

    def test_account_page_requires_login(self) -> None:
        response = self.client.get(reverse("accounts:account"))

        self.assertRedirects(
            response,
            f"{reverse('accounts:login')}?next={reverse('accounts:account')}",
        )

    def test_header_links_the_username_to_the_account_page(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(reverse("practice:landing"))

        self.assertContains(response, f'href="{reverse("accounts:account")}"')
        self.assertContains(response, "reader")

    def test_new_account_shows_settings_and_an_empty_practice_summary(self) -> None:
        self.client.force_login(self.user)

        response = self.client.get(reverse("accounts:account"))

        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "Your account")
        self.assertContains(response, "reader@example.com")
        self.assertContains(response, "data-voice-picker")
        self.assertContains(response, "Xiaoxiao")
        for preference in ("mtr.speechSpeed", "mtr.hanziStyle", "mtr.theme"):
            self.assertContains(response, f'data-pref="{preference}"')
        self.assertContains(response, "data-pinyin-style")
        self.assertContains(response, "account.js")
        self.assertContains(response, "Nothing here yet")
        self.assertNotContains(response, "Sentences read")
        self.assertFalse(response.context["stats"].has_practice)

    def test_stats_summarize_practice_sessions_and_hints(self) -> None:
        deck = self.practice_deck(owner=self.user)
        finished = PracticeSession.objects.create(
            deck=deck,
            user=self.user,
            finished_at=timezone.now(),
        )
        self.read_sentence(finished, item_index=0, response_time_ms=40_000)
        self.read_sentence(
            finished,
            item_index=1,
            response_time_ms=50_000,
            looked_up="谢你",
            revealed_sentence=True,
        )
        unfinished = PracticeSession.objects.create(deck=deck, user=self.user)
        self.read_sentence(
            unfinished,
            item_index=0,
            response_time_ms=30_000,
            looked_up="你",
        )
        # Shown but not yet read: must not count as a sentence read.
        PracticeAttempt.objects.create(
            session=unfinished,
            item=deck.items.all()[1],
        )

        stats = account_stats(self.user)

        self.assertEqual(stats.sessions_started, 2)
        self.assertEqual(stats.sessions_completed, 1)
        self.assertEqual(stats.sentences_read, 3)
        self.assertEqual(stats.sentences_without_hints, 1)
        self.assertEqual(stats.reading_seconds, 120)
        self.assertEqual(stats.reading_time, "2 min")
        self.assertEqual(stats.character_lookups, 3)
        self.assertEqual(stats.sentence_reveals, 1)
        self.assertEqual(stats.decks_created, 1)
        self.assertEqual(stats.study_recordings, 0)
        self.assertIsNotNone(stats.last_practiced_at)
        self.assertEqual(
            stats.top_characters,
            [
                {"character": "你", "lookups": 2, "pinyin": "ni3"},
                {"character": "谢", "lookups": 1, "pinyin": "xie4"},
            ],
        )
        self.assertEqual(
            [(session.pk, session.sentences_read) for session in stats.recent_sessions],
            [(unfinished.pk, 1), (finished.pk, 2)],
        )

    def test_account_page_renders_practice_stats(self) -> None:
        deck = self.practice_deck(owner=self.user)
        session = PracticeSession.objects.create(deck=deck, user=self.user)
        self.read_sentence(
            session,
            item_index=0,
            response_time_ms=90_000,
            looked_up="好",
        )
        self.client.force_login(self.user)

        response = self.client.get(reverse("accounts:account"))

        self.assertNotContains(response, "Nothing here yet")
        self.assertContains(response, "Sentences read")
        self.assertContains(response, "Characters you look up most")
        self.assertContains(response, "好")
        self.assertContains(response, "hao3")
        self.assertContains(response, "Greetings")
        self.assertContains(response, reverse("practice:session", args=(session.pk,)))
        self.assertContains(response, "You have created 1 deck.")

    def test_stats_leave_out_other_accounts(self) -> None:
        other = User.objects.create_user(
            username="other",
            email="other@example.com",
            password="correct-horse-battery-staple",
        )
        deck = self.practice_deck(owner=other)
        session = PracticeSession.objects.create(deck=deck, user=other)
        self.read_sentence(
            session,
            item_index=0,
            response_time_ms=20_000,
            looked_up="你",
            revealed_sentence=True,
        )

        stats = account_stats(self.user)

        self.assertFalse(stats.has_practice)
        self.assertEqual(stats.decks_created, 0)
        self.assertEqual(stats.sentences_read, 0)
        self.assertEqual(stats.character_lookups, 0)
        self.assertEqual(stats.top_characters, [])
        self.assertEqual(stats.recent_sessions, [])

    def test_reading_time_caps_a_prompt_left_open(self) -> None:
        deck = self.practice_deck(owner=None)
        session = PracticeSession.objects.create(deck=deck, user=self.user)
        self.read_sentence(session, item_index=0, response_time_ms=3 * 60 * 60 * 1000)
        self.read_sentence(session, item_index=1, response_time_ms=60_000)

        stats = account_stats(self.user)

        self.assertEqual(stats.reading_seconds, MAX_COUNTED_ATTEMPT_MS // 1000 + 60)
        self.assertEqual(stats.decks_created, 0)

    def test_reading_time_label_scales_from_seconds_to_hours(self) -> None:
        self.assertEqual(AccountStats(reading_seconds=20).reading_time, "<1 min")
        self.assertEqual(AccountStats(reading_seconds=45 * 60).reading_time, "45 min")
        self.assertEqual(AccountStats(reading_seconds=2 * 3600).reading_time, "2 h")
        self.assertEqual(
            AccountStats(reading_seconds=2 * 3600 + 5 * 60).reading_time,
            "2 h 5 min",
        )

    def test_stats_count_accepted_study_recordings_made_while_signed_in(self) -> None:
        experiment = Experiment.objects.get(slug="mandarin-tone-reading")
        base = BaseSyllable.objects.create(
            ascii="ma",
            pinyin_base="ma",
            onset="m",
            nucleus="a",
            ipa_base="ma",
        )
        stimulus = Stimulus.objects.create(
            stable_id="ma1",
            base_syllable=base,
            condition=Stimulus.Condition.TONE_BEARING,
            target_tone=1,
            display_text="mā",
        )

        def recordings_for(user: User | None) -> None:
            enrollment = Enrollment.objects.create(
                participant=Participant.objects.create(user=user),
                experiment=experiment,
                routing_reason="Test enrollment.",
            )
            session = RecordingSession.objects.create(
                enrollment=enrollment,
                target_duration_seconds=60,
            )
            for index, status in enumerate(
                (
                    RecordingAttempt.Status.ACCEPTED,
                    RecordingAttempt.Status.ACCEPTED,
                    RecordingAttempt.Status.TIMED_OUT,
                ),
                start=1,
            ):
                RecordingAttempt.objects.create(
                    session=session,
                    stimulus=stimulus,
                    stimulus_index=index,
                    status=status,
                )

        recordings_for(self.user)
        recordings_for(None)

        stats = account_stats(self.user)

        self.assertEqual(stats.study_recordings, 2)
        self.assertFalse(stats.has_practice)

        self.client.force_login(self.user)
        response = self.client.get(reverse("accounts:account"))
        self.assertContains(response, "You have recorded 2 syllables for the study")
