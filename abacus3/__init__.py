"""Abacus 3.0: six fixed steps for every work package, as a Flask blueprint (so it can go on
the online dashboards site later, like Inside Track). On a PC, run.bat starts server.py."""
from .routes import bp

__all__ = ["bp"]
