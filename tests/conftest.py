"""The boat, loaded once per test module."""

import pytest

from benchysdf import MeshSDF, benchy


@pytest.fixture(scope="module")
def b() -> MeshSDF:
    return benchy()
