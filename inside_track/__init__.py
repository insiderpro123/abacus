"""Inside Track 2.0, Insider Pro's finance system, as a drop-in Flask blueprint.

    from inside_track import bp as inside_track_bp
    app.register_blueprint(inside_track_bp)

On a PC, run.bat starts server.py one folder up, which registers it over data\\inside_track.json.
On the live process dashboard it keeps its data in the site's database and asks for its own
password (INSIDE_TRACK_PASSWORD). See README.md in 03 Live, "Putting it on the live process
dashboard".
"""
from .routes import bp

__all__ = ["bp"]
