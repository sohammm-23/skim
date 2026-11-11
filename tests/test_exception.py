import sys
import pytest
from src.utils.exception import CustomException, error_message_detail


def _always_fail():
    raise ValueError("boom")


def test_single_arg_construction():
    # regression: CustomException(e) used to raise TypeError inside handlers
    exc = CustomException(ValueError("boom"))
    assert "boom" in str(exc)


def test_two_arg_construction_includes_traceback_info():
    try:
        _always_fail()
    except ValueError as e:
        exc = CustomException(e, sys)
    assert "boom" in str(exc)
    assert "always_fail" in str(exc) or "test_exception" in str(exc)


def test_subclass_of_exception_and_catchable():
    with pytest.raises(Exception):
        try:
            _always_fail()
        except ValueError as e:
            raise CustomException(e, sys)
