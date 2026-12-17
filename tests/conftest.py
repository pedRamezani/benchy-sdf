import pytest

from benchysdf import benchy


@pytest.fixture(scope="module")
def b():
    return benchy()
