import json
import re

from .base import Provider


class MockProvider(Provider):
    """Deterministic fixture provider so tests never use real quota (AI-22)."""

    name = "mock"

    def generate(self, prompt: str, task: str, timeout: float = 0) -> dict:
        questions = [
            {
                "prompt": f"Question {i + 1} about {task}",
                "options": ["A", "B", "C", "D"],
                "correct_index": i % 4,
            }
            for i in range(5 if task in {"retest", "lesson_check"} else 10)
        ]
        if task in {"quiz", "retest", "lesson_check"}:
            return {"questions": questions}
        if task == "outline":
            return {"topics": [f"Topic {i + 1}" for i in range(5)]}
        if task == "lesson":
            return {
                "content": {
                    "objectives": "What you will learn",
                    "explanation": "Core explanation",
                    "code_examples": "```python\nprint('hello')\n```",
                    "practice": "Practice tasks",
                    "summary": "Key takeaways",
                }
            }
        if task == "tutor":
            question = ""
            match = re.search(r'"question":\s*"([^"\\]*(?:\\.[^"\\]*)*)"', prompt)
            if match:
                try:
                    question = json.loads(f'"{match.group(1)}"')
                except json.JSONDecodeError:
                    question = match.group(1)
            subject = question.strip() or "that topic"
            language_match = re.search(r'"language":\s*"([^"]+)"', prompt)
            language = language_match.group(1) if language_match else "en"
            lines = {
                "hi": (
                    f"आइए “{subject}” को साथ मिलकर समझते हैं।\n"
                    "1. जो स्तर आपने पहले सिद्ध किया है, वहीं से शुरू करें।\n"
                    "2. विचार को सबसे छोटे उदाहरण में तोड़ें।\n"
                    "3. वही उदाहरण आज़माएँ और अपने अगले पाठ से मिलाएँ।\n"
                    "अगर कोई कदम स्पष्ट न हो तो मुझसे दोबारा पूछें।"
                ),
                "hinglish": (
                    f"Chalo “{subject}” ko together solve karte hain.\n"
                    "1. Jo level tumne pehle prove kiya hai, wahin se start karo.\n"
                    "2. Idea ko sabse chote example mein tod do.\n"
                    "3. Woh example try karo aur apne next lesson se match karo.\n"
                    "Koi step clear na ho toh mujhe dobara poocho."
                ),
            }.get(language)
            if lines is None:
                lines = (
                    f"Let's work through “{subject}” together.\n"
                    "1. Start from the level you have already proven — you don't need to relearn everything.\n"
                    "2. Break the idea into the smallest example you can actually run or explain.\n"
                    "3. Try that example, then check it against your next lesson topic.\n"
                    "Ask me a follow-up if any step still feels unclear."
                )
            return {"answer": lines}
        raise ValueError(f"Unknown task: {task}")
