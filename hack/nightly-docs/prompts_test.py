"""Guard the link rules the documentation prompts give the models."""

from pathlib import Path
import unittest

HERE = Path(__file__).resolve().parent
PROMPTS = ('plan.md', 'write.md', 'review.md', 'maintenance-write.md', 'maintenance-review.md')
# The site serves pages under /docs, and the renderer rejects absolute links:
# pages link to each other with relative .md paths (src/lib/markdown/links.ts).
STALE = ('/ome/<section>', '/ome/docs/', '/ome/ base path')


class PromptLinkRuleTests(unittest.TestCase):
    def test_prompts_never_ask_for_absolute_site_links(self):
        for name in PROMPTS:
            text = (HERE / name).read_text()
            with self.subTest(prompt=name):
                for stale in STALE:
                    self.assertNotIn(stale, text)

    def test_writing_prompts_ask_for_relative_md_links(self):
        for name in ('write.md', 'maintenance-write.md', 'maintenance-review.md'):
            with self.subTest(prompt=name):
                self.assertIn('relative .md', (HERE / name).read_text())


if __name__ == '__main__':
    unittest.main()
