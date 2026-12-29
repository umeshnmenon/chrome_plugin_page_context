"""JSON CRUD with strict path validation, atomic replacement, optimistic concurrency."""
from __future__ import annotations
from pathlib import Path
from datetime import datetime, timezone
import json
import os
import re
import tempfile
import uuid
import time
from contextlib import contextmanager
from .core import validate_target

IDENTIFIER = re.compile(r'^[a-f0-9]{32}$')

class AssessmentStore:
    def __init__(self, root: str | Path):
        self.root = Path(root).resolve()

    def _folder(self, repo: str, number: int) -> Path:
        validate_target(repo, number)
        owner, name = repo.split('/')
        return self.root / owner / name / f'pr-{number}'

    def _path(self, repo: str, number: int, assessment_id: str) -> Path:
        if not isinstance(assessment_id, str) or not IDENTIFIER.fullmatch(assessment_id):
            raise ValueError('Invalid assessment ID. Supply the 32-character ID returned by create_assessment.')
        return self._folder(repo, number) / (assessment_id + '.json')

    @staticmethod
    @contextmanager
    def _lock(path: Path):
        """Cross-process exclusive lock with bounded contention handling."""
        lock = path.with_suffix('.lock')
        lock.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + 5
        while True:
            try:
                fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                break
            except FileExistsError:
                if time.monotonic() >= deadline:
                    raise ValueError('Assessment is locked. Retry after the concurrent update completes.')
                time.sleep(0.025)
        try:
            os.close(fd)
            yield
        finally:
            lock.unlink(missing_ok=True)

    @staticmethod
    def _atomic(path: Path, data: dict):
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix='.assessment-', suffix='.tmp', dir=path.parent)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(data, f, indent=2, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)

    def create(self, repo: str, number: int, assessment: dict) -> dict:
        validate_target(repo, number)
        if assessment.get('repository') != repo or assessment.get('pr_number') != number:
            raise ValueError('Assessment target does not match the selected PR.')
        if not isinstance(assessment.get('head_sha'), str) or not re.fullmatch('[a-fA-F0-9]{40}', assessment['head_sha']):
            raise ValueError('Assessment must contain a valid head SHA.')
        item = {**assessment, 'id': uuid.uuid4().hex, 'version': 1,
                'updated_at': datetime.now(timezone.utc).isoformat()}
        path = self._path(repo, number, item['id'])
        self._atomic(path, item)
        return item

    def read(self, repo: str, number: int, assessment_id: str) -> dict:
        path = self._path(repo, number, assessment_id)
        try:
            return json.loads(path.read_text(encoding='utf-8'))
        except FileNotFoundError as exc:
            raise ValueError('Assessment not found. Use list_assessments and select a valid ID.') from exc
        except json.JSONDecodeError as exc:
            raise ValueError('Assessment file is corrupted. Restore a known good backup before retrying.') from exc

    def list(self, repo: str, number: int) -> list[dict]:
        folder = self._folder(repo, number)
        if not folder.exists():
            return []
        items = []
        for path in folder.glob('*.json'):
            try:
                data = self.read(repo, number, path.stem)
                items.append({k: data.get(k) for k in ('id', 'version', 'head_sha', 'verdict', 'updated_at')})
            except ValueError:
                continue
        return sorted(items, key=lambda d: d.get('updated_at') or '', reverse=True)

    def update(self, repo: str, number: int, assessment_id: str, expected_version: int, notes: str) -> dict:
        if type(expected_version) is not int or expected_version < 1:
            raise ValueError('expected_version must be a positive integer.')
        if not isinstance(notes, str) or len(notes) > 2000:
            raise ValueError('Notes must be text of 2000 characters or fewer.')
        path = self._path(repo, number, assessment_id)
        with self._lock(path):
            item = self.read(repo, number, assessment_id)
            if item['version'] != expected_version:
                raise ValueError('Assessment version conflict. Re-read the assessment before updating.')
            item.update(notes=notes, version=expected_version + 1, updated_at=datetime.now(timezone.utc).isoformat())
            self._atomic(path, item)
            return item

    def delete(self, repo: str, number: int, assessment_id: str) -> dict:
        path = self._path(repo, number, assessment_id)
        with self._lock(path):
            if not path.is_file():
                raise ValueError('Assessment not found. List assessments before deletion.')
            path.unlink()
        return {'deleted': assessment_id}
