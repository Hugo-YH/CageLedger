import json
import os
import subprocess
import sys
import unittest
from pathlib import Path


class AIModelConfigTests(unittest.TestCase):
    def load_config(self, **overrides):
        environment = {key: value for key, value in os.environ.items() if not key.startswith("DEEPSEEK_")}
        environment.update(overrides)
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                "import json; from server_app import config; "
                "print(json.dumps([config.DEEPSEEK_API_URL, config.DEEPSEEK_MODEL, "
                "config.DEEPSEEK_VISION_MODEL]))",
            ],
            cwd=Path(__file__).resolve().parent.parent,
            env=environment,
            check=True,
            capture_output=True,
            text=True,
            timeout=10,
        )
        return json.loads(result.stdout)

    def test_default_endpoint_and_default_or_blank_models_use_flash(self):
        expected = ["https://api.deepseek.com/chat/completions", "deepseek-flash", "deepseek-flash"]
        self.assertEqual(self.load_config(), expected)
        self.assertEqual(self.load_config(DEEPSEEK_MODEL=" ", DEEPSEEK_VISION_MODEL=" "), expected)
        self.assertEqual(self.load_config(DEEPSEEK_API_URL=" "), ["", "deepseek-flash", "deepseek-flash"])

    def test_explicit_gateway_and_text_and_vision_model_choices_remain_independent(self):
        gateway = "https://gateway.example.test/v1/chat/completions"
        self.assertEqual(
            self.load_config(DEEPSEEK_API_URL=gateway, DEEPSEEK_MODEL="deepseek-chat", DEEPSEEK_VISION_MODEL="vision"),
            [gateway, "deepseek-chat", "vision"],
        )
        self.assertEqual(
            self.load_config(DEEPSEEK_API_URL=gateway, DEEPSEEK_MODEL="text"), [gateway, "text", "deepseek-flash"]
        )
