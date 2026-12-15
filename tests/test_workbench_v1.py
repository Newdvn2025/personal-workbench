import tempfile
import unittest
from pathlib import Path

from workbench_assistant import assistant_turn
from workbench_flow import Flow
from workbench_model import ModelConfig
from workbench_store import Store


class PersonalWorkbenchV1Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store(data_dir=self.root / "data", article_root=self.root / "articles")
        self.store.initialize()
        self.models = ModelConfig(data_dir=self.root / "data")

    def tearDown(self):
        self.tmp.cleanup()

    def test_task_idea_and_flow_roundtrip(self):
        res = assistant_turn(self.store, self.models, {"message": "主线：完成甘特图排期核对"})
        self.assertIn("item", res)
        self.assertEqual(res["item"]["lane"], "main")
        items, _ = self.store.snapshot()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["lane"], "main")

        flow = Flow(self.store, self.models)
        entry = flow.capture({"reflection": "今天发现任务和知识库拆成两个独立端口后两边可以同时打开。", "direct": True})
        self.assertIn("id", entry)
        self.assertIn("day", entry)


if __name__ == "__main__":
    unittest.main()
