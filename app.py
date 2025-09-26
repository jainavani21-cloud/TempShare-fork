import os
import logging
from io import BytesIO
import qrcode
import socket
from flask import (
    Flask,
    render_template,
    request,
    jsonify,
    send_file,
    safe_join,
)
from flask_socketio import SocketIO
from werkzeug.utils import secure_filename

# ---- Configuration ----
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads")
MAX_FILENAME_LENGTH = 255
MAX_EXTENSION_LENGTH = 10

# ensure uploads folder exists
os.makedirs(UPLOAD_FOLDER, exist_ok=True)

# basic logger
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__, static_folder="static", template_folder="templates")
app.config["SECRET_KEY"] = os.environ.get("TEMP_SHARE_SECRET") or os.urandom(24)
app.config["UPLOAD_FOLDER"] = UPLOAD_FOLDER

# Allow cross-origin sockets for LAN usage
socketio = SocketIO(app, cors_allowed_origins="*")

# In-memory map of filename -> absolute path
files = {}


def get_local_ip():
    """Return the machine's LAN IP or 127.0.0.1 as fallback."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # Doesn't actually connect, just triggers kernel to provide a route
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
    except Exception:
        ip = "127.0.0.1"
    finally:
        s.close()
    return ip


def is_allowed_filename(filename: str) -> bool:
    """Basic validation for filename and extension to avoid e.g. 'name.' or '../' attacks."""
    if not filename or len(filename) > MAX_FILENAME_LENGTH:
        return False

    if "." not in filename:
        return False

    name, ext = filename.rsplit(".", 1)
    if not name or not ext:
        return False

    if len(ext) > MAX_EXTENSION_LENGTH:
        return False

    # extension should be alphanumeric (common case like 'png', 'txt', 'pdf', 'jpeg', 'tar.gz' not supported)
    if not ext.isalnum():
        return False

    return True


def unique_path_for(filename: str) -> str:
    """
    Return a unique filesystem path under UPLOAD_FOLDER for the given sanitized filename.
    If a file with the same name exists, append (1), (2), ...
    """
    base, ext = os.path.splitext(filename)
    candidate = filename
    i = 1
    dest = os.path.join(app.config["UPLOAD_FOLDER"], candidate)
    while os.path.exists(dest):
        candidate = f"{base}({i}){ext}"
        dest = os.path.join(app.config["UPLOAD_FOLDER"], candidate)
        i += 1
    return dest


@app.route("/")
def index():
    """Render main page. share_url uses the machine LAN IP so others on LAN can connect."""
    share_url = f"http://{get_local_ip()}:5000"
    # send list of filenames (keys) to template for initial rendering
    return render_template("index.html", files=list(files.keys()), share_url=share_url)


@app.route("/upload", methods=["POST"])
def upload_file():
    """Handle file uploads. Returns JSON only (suitable for fetch/AJAX)."""
    if "file" not in request.files:
        return jsonify({"error": "No file part"}), 400

    file = request.files["file"]
    if not file or file.filename == "":
        return jsonify({"error": "No selected file"}), 400

    # Use secure_filename first then validate
    original_filename = file.filename
    filename = secure_filename(original_filename)

    if not is_allowed_filename(filename):
        return jsonify({"error": "Invalid filename"}), 400

    # Guarantee a unique filesystem path to avoid accidental overwrite
    file_path = unique_path_for(filename)
    try:
        file.save(file_path)
        stored_filename = os.path.basename(file_path)
        files[stored_filename] = file_path

        # notify clients (broadcast so all connected receive it)
        socketio.emit("file_added", {"filename": stored_filename}, broadcast=True)
        logger.info("Saved upload: %s", file_path)
        return jsonify({"message": "File uploaded successfully", "filename": stored_filename})
    except Exception as exc:
        logger.exception("Failed saving upload")
        return jsonify({"error": "Internal server error"}), 500


@app.route("/files")
def list_files():
    """Return JSON list of available filenames."""
    return jsonify(list(files.keys()))


@app.route("/download/<path:filename>")
def download_file(filename):
    """
    Send a file as attachment. We sanitize filename and ensure it points inside UPLOAD_FOLDER
    and is tracked in our `files` map to avoid arbitrary file reads.
    """
    safe_name = secure_filename(filename)
    if safe_name not in files:
        return jsonify({"error": "File not found"}), 404

    file_path = files.get(safe_name)
    if not file_path or not os.path.exists(file_path):
        # clean up mapping if file missing
        files.pop(safe_name, None)
        return jsonify({"error": "File not found"}), 404

    try:
        # send_file handles content-disposition for attachment
        return send_file(
            file_path,
            as_attachment=True,
            download_name=safe_name,
            mimetype="application/octet-stream",
        )
    except Exception:
        logger.exception("Error while sending file %s", file_path)
        return jsonify({"error": "Error downloading file"}), 500


@app.route("/remove/<path:filename>", methods=["POST", "GET"])
def remove_file(filename):
    """
    Remove the file if present. Accepts GET/POST for convenience of simple fetch calls.
    """
    safe_name = secure_filename(filename)
    if safe_name not in files:
        return jsonify({"error": "File not found"}), 404

    file_path = files.get(safe_name)
    try:
        if file_path and os.path.exists(file_path):
            os.remove(file_path)
        # remove mapping whether file existed or not
        files.pop(safe_name, None)
        socketio.emit("file_removed", {"filename": safe_name}, broadcast=True)
        logger.info("Removed file: %s", safe_name)
        return jsonify({"message": "File removed successfully"})
    except Exception:
        logger.exception("Failed to remove file %s", safe_name)
        return jsonify({"error": "Internal server error"}), 500


@app.route("/get-qr")
def generate_qr():
    """Generate a QR code in-memory for the share URL and return PNG bytes (no file left behind)."""
    local_ip = get_local_ip()
    url = f"http://{local_ip}:5000"

    qr = qrcode.QRCode(version=1, box_size=6, border=2)
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")

    buffer = BytesIO()
    img.save(buffer, format="PNG")
    buffer.seek(0)
    return send_file(buffer, mimetype="image/png")


@app.route("/get-url")
def get_url():
    local_ip = get_local_ip()
    return jsonify({"url": f"http://{local_ip}:5000"})


if __name__ == "__main__":
    # For local testing - accessible on LAN
    socketio.run(app, host="0.0.0.0", port=5000, debug=True)
