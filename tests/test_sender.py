import os
import unittest
from email import policy
from email.header import decode_header, make_header
from email.parser import Parser
from unittest.mock import MagicMock, patch

import app
import mail
from sender import DEFAULT_SENDER_EMAIL, DEFAULT_SENDER_NAME, format_sender


class SenderFormattingTests(unittest.TestCase):
    def test_default_from(self):
        self.assertEqual(
            format_sender(DEFAULT_SENDER_EMAIL, DEFAULT_SENDER_NAME),
            "Gary from T-Shirt Help Desk <hello@tshirthelpdesk.com>",
        )

    def test_display_names_round_trip_through_from_header(self):
        for name in ('Pixel Noise, "Studio"', "Équipe Pixel Noise", "雪" * 100):
            with self.subTest(name=name):
                sender = format_sender(DEFAULT_SENDER_EMAIL, name)
                self.assertTrue(sender.isascii())
                self.assertNotIn("\n", sender)
                header = Parser(policy=policy.default).parsestr(f"From: {sender}\n\n")["From"]
                if name.isascii():
                    self.assertEqual(header.addresses[0].display_name, name)
                else:
                    encoded_name = sender.rsplit(" <", 1)[0]
                    self.assertEqual(str(make_header(decode_header(encoded_name))), name)
                self.assertEqual(header.addresses[0].addr_spec, DEFAULT_SENDER_EMAIL)

    def test_invalid_header_values(self):
        for email, name in (
            (DEFAULT_SENDER_EMAIL, "Gary\r\nBcc: someone@example.com"),
            (DEFAULT_SENDER_EMAIL, "x" * 101),
            ("first@example.com, second@example.com", "Gary"),
            ("hello@example.com\r\n", "Gary"),
            ("nobody", "Gary"),
        ):
            with self.subTest(email=email, name=name), self.assertRaises(ValueError):
                format_sender(email, name)


class SenderIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.db = MagicMock()
        self.db.__enter__.return_value = self.db
        self.names = []
        self.message = {
            "id": 1, "contact_id": 2, "list_id": 3,
            "subject": "Example", "html": "<p>Example</p>",
        }
        self.db.execute.side_effect = self.query

    def query(self, sql, params=()):
        cursor = MagicMock()
        if "SELECT email, display_name FROM sender_names" in sql:
            cursor.fetchall.return_value = self.names
        elif "SELECT display_name FROM sender_names" in sql:
            cursor.fetchone.return_value = next((row for row in self.names if row["email"] == params[0]), None)
        elif "INSERT INTO sender_names" in sql:
            email, name = params
            self.names = [{"email": email, "display_name": name}]
        elif "pg_try_advisory_lock" in sql:
            cursor.fetchone.return_value = {"locked": True}
        elif "SELECT status FROM campaigns" in sql:
            cursor.fetchone.return_value = {"status": "sending"}
        elif "SELECT h.*" in sql:
            cursor.fetchone.return_value = self.message
            cursor.fetchall.return_value = [self.message]
        elif "SELECT * FROM contacts" in sql:
            cursor.fetchone.return_value = {
                "id": 2, "email": "test@example.com", "status": "subscribed",
                "unsubscribe_token": "example-token",
            }
        elif "AS remaining" in sql:
            cursor.fetchone.return_value = {"remaining": 0, "uncertain": 0}
        return cursor

    def test_due_and_send_now_pass_sender_to_ses(self):
        with patch.dict(os.environ, {
            "AWS_REGION": "us-east-1", "EMAIL_SENDING_ENABLED": "true",
            "SES_FROM_EMAIL": DEFAULT_SENDER_EMAIL, "APP_BASE_URL": "https://example.com",
        }), patch("mail.connect", return_value=self.db), patch("mail.boto3.client") as client:
            send_email = client.return_value.send_email
            for message_type in ({"campaign_id": 1}, {"step_id": 2}):
                with self.subTest(message_type=message_type):
                    self.message.update(campaign_id=None, step_id=None)
                    self.message.update(message_type)
                    send_email.reset_mock()
                    mail.send_due(1)
                    send_email.assert_called_once()
                    self.assertEqual(send_email.call_args.kwargs["FromEmailAddress"],
                                     f"{DEFAULT_SENDER_NAME} <{DEFAULT_SENDER_EMAIL}>")
            self.names = [{"email": "pixel@example.com", "display_name": "Pixel Noise"}]
            os.environ["SES_FROM_EMAIL"] = "pixel@example.com"
            self.message["html"] = "<p>Custom builder HTML</p>"
            mail.send_campaign_batch(1)
            self.assertEqual(send_email.call_args.kwargs["FromEmailAddress"],
                             "Pixel Noise <pixel@example.com>")
            html = send_email.call_args.kwargs["Content"]["Simple"]["Body"]["Html"]["Data"]
            self.assertIn(self.message["html"], html)
            self.assertIn("/unsubscribe/example-token", html)

    def test_settings_save_and_display_name_in_a_new_session(self):
        with patch.dict(app.app.config, SECRET_KEY="unit-test-key"), patch("app.connect", return_value=self.db):
            client = app.app.test_client()
            with client.session_transaction() as session:
                session.update(admin=True, csrf="test-csrf")
            response = client.post("/manage/sender-settings/save", data={
                "csrf": "test-csrf", "sender_email": "Pixel@Example.com", "sender_name": "Pixel Noise",
            })
            self.assertEqual(response.status_code, 302)
            self.assertEqual(self.names, [{"email": "pixel@example.com", "display_name": "Pixel Noise"}])

            new_client = app.app.test_client()
            with new_client.session_transaction() as session:
                session.update(admin=True, csrf="new-csrf")
            response = new_client.get("/sender-settings")
            self.assertEqual(response.status_code, 200)
            self.assertIn(b'pixel@example.com', response.data)
            self.assertIn(b'Pixel Noise', response.data)
            self.assertIn(DEFAULT_SENDER_NAME.encode(), response.data)
