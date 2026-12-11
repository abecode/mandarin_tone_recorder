"""The landing page should show the intended third-tone contour."""

from django.test import SimpleTestCase
from django.urls import reverse


class HomeContourTests(SimpleTestCase):
    def test_third_tone_is_low_falling(self) -> None:
        response = self.client.get(reverse("home"))

        self.assertContains(response, 'aria-label="mǎ, third tone, low falling.')
        self.assertContains(response, 'd="M6 23C16 28 28 33 42 34"')
        self.assertNotContains(response, "dipping")
