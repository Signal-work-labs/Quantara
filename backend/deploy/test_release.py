"""Exercise the release shell with a real scratch Git tree and fake Docker/HTTP."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("release.sh").resolve()

DOCKER = r"""
set -eu
printf '%s\n' "$*" >> "$TEST_ROOT/log"
if [[ "$1" == inspect && "$3" == *Health* ]]; then
  if [[ "$CASE" == unhealthy || ( "$CASE" == rollback && -f "$TEST_ROOT/release" ) ]]; then
    echo unhealthy
  else
    echo healthy
  fi
elif [[ "$1" == inspect ]]; then
  kind=old; [[ ! -f "$TEST_ROOT/release" ]] || kind=new
  echo "image-${4#quantara-}-$kind"
elif [[ "$*" == 'image inspect '* ]]; then
  case "$*" in *rollback-backend*) echo image-backend-old;; *rollback-frontend*) echo image-frontend-old;;
  *release-backend*) echo image-backend-new;; *release-frontend*) echo image-frontend-new;; esac
elif [[ "$*" == *"psql "* ]]; then
  if [[ "$CASE" == drift && -f "$TEST_ROOT/release" ]]; then echo changed; else echo previous; fi
elif [[ "$*" == *"alembic "* ]]; then
  if [[ "$CASE" == migration ]]; then echo 'next (head)'; else echo 'previous (head)'; fi
elif [[ "$*" == *"pg_dump "* ]]; then
  printf 'verified synthetic archive'
elif [[ "$*" == *"pg_restore "* ]]; then
  cat >/dev/null; [[ "$CASE" != backup_bad ]]
elif [[ "$*" == *" up "* ]]; then
  while [[ "$1" != up ]]; do file="$1"; shift; done
  if grep -q 'image: quantara-release' "$file"; then
    touch "$TEST_ROOT/release"
    [[ "$CASE" != drift ]]
  else
    rm -f "$TEST_ROOT/release"
    touch "$TEST_ROOT/rollback"
  fi
fi
"""


class ReleaseTest(unittest.TestCase):
    def scenario(self, name):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "backend").mkdir()
            (root / "frontend").mkdir()
            (root / "backend" / "Dockerfile").write_text("FROM scratch\n")
            (root / "frontend" / "Dockerfile").write_text("FROM scratch\n")
            (root / "backend" / ".env").write_text("DOMAIN=app.example.org\n")
            (root / ".gitignore").write_text("backend/.env\n")
            bindir = root / "mocks"
            bindir.mkdir()
            for cmd, script in {
                "docker": DOCKER,
                "curl": 'case "$*" in *watchlist*) echo 401;; *) echo "<html>";; esac',
                "sleep": "true",
            }.items():
                path = bindir / cmd
                path.write_text("#!/usr/bin/env bash\n" + script + "\n")
                path.chmod(0o700)

            def git(*args):
                return subprocess.check_output(["git", "-C", directory, *args], text=True, stderr=subprocess.DEVNULL).strip()

            git("init", "-q")
            git("add", ".gitignore", "backend/Dockerfile", "frontend/Dockerfile")
            git("-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "-qm", "baseline")
            old = git("rev-parse", "HEAD")
            (root / "backend" / "Dockerfile").write_text("FROM scratch\n# release\n")
            git("-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "-qam", "candidate")
            new = git("rev-parse", "HEAD")
            git("checkout", "-q", "--detach", old)
            env = {**os.environ, "PATH": str(bindir) + os.pathsep + os.environ["PATH"], "CASE": name, "TEST_ROOT": directory}
            result = subprocess.run(["bash", str(SCRIPT), directory, old, new], env=env, text=True, capture_output=True)
            return result, git("rev-parse", "HEAD") == new, (root / "rollback").exists(), (root / "release").exists()

    def test_success_promotes_after_verification(self):
        result, promoted, restored, applied = self.scenario("ok")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((promoted, restored, applied), (True, False, True))

    def test_migration_or_bad_backup_never_replaces_containers(self):
        for scenario in ("migration", "backup_bad", "unhealthy"):
            with self.subTest(scenario=scenario):
                result, promoted, restored, applied = self.scenario(scenario)
                self.assertEqual(result.returncode, 3, result.stderr)
                self.assertEqual((promoted, restored, applied), (False, False, False))

    def test_failed_pair_rolls_back_only_with_same_schema(self):
        result, promoted, restored, applied = self.scenario("rollback")
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertEqual((promoted, restored, applied), (False, True, False))
        result, promoted, restored, applied = self.scenario("drift")
        self.assertIn("schema compatibility unverified", result.stderr)
        self.assertEqual((promoted, restored, applied), (False, False, True))


if __name__ == "__main__":
    unittest.main()
