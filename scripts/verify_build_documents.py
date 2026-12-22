"""Cover a source checkout with and without separate release copy."""
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.build_release import release_documents


class ReleaseDocumentTests(unittest.TestCase):
    def test_checkout_provides_both_documents(self):
        install, notes = release_documents(Path(__file__).resolve().parents[1])
        self.assertEqual((install.name, notes.name), ('INSTALL.md', 'RELEASE_NOTES.md'))
        self.assertEqual(install.parent, notes.parent)

    def test_override_is_used_only_as_a_pair(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            standard = root / 'scripts/release'
            supplied = root / 'docs/release'
            for directory in (standard, supplied):
                directory.mkdir(parents=True)
            (standard / 'INSTALL.md').write_text('install')
            (standard / 'RELEASE_NOTES.md').write_text('release notes')
            self.assertEqual(release_documents(root)[0].parent, standard)
            (supplied / 'INSTALL.md').write_text('custom install')
            with self.assertRaises(ValueError):
                release_documents(root)
            (supplied / 'RELEASE_NOTES.md').write_text('custom release notes')
            self.assertEqual([p.parent for p in release_documents(root)], [supplied, supplied])


if __name__ == '__main__':
    unittest.main(verbosity=2)
