from django.test import SimpleTestCase

from config.envfile import read_env_file


class EnvFileTests(SimpleTestCase):
    def test_lines_are_read_whatever_the_spacing_line_endings_and_comments(self):
        text = "\ufeff# comment\r\nBP_API_KEY=abc123\r\n \r\n  SMTP_HOST = smtp.office365.com  \r\nexport A='quoted # not a comment'\nB=\"x\"\nC=value # trailing comment\nnot a line\n"
        self.assertEqual(
            read_env_file(text),
            {"BP_API_KEY": "abc123", "SMTP_HOST": "smtp.office365.com", "A": "quoted # not a comment", "B": "x", "C": "value"},
        )
