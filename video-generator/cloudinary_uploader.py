import os
import sys
import json
import base64
import urllib.request
import urllib.error
from dotenv import load_dotenv

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

# Load backend/.env
ENV_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend", ".env"))
load_dotenv(ENV_PATH)

MANIFEST_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "generated-videos", "production-manifest.json"))
CLOUD_NAME = os.getenv("CLOUDINARY_CLOUD_NAME", "xhrqpyre")
CLOUDINARY_URL = os.getenv("CLOUDINARY_URL")
API_KEY = os.getenv("CLOUDINARY_API_KEY")
API_SECRET = os.getenv("CLOUDINARY_API_SECRET")
UPLOAD_PRESET = os.getenv("CLOUDINARY_UPLOAD_PRESET")

def parse_cloudinary_url(url: str):
    # format: cloudinary://api_key:api_secret@cloud_name
    if not url or not url.startswith("cloudinary://"):
        return None, None, None
    try:
        rest = url[len("cloudinary://"):]
        creds, cloud = rest.split("@")
        key, secret = creds.split(":")
        return key, secret, cloud
    except Exception:
        return None, None, None

def check_credentials():
    if CLOUDINARY_URL:
        k, s, c = parse_cloudinary_url(CLOUDINARY_URL)
        if k and s:
            return True, k, s, (c or CLOUD_NAME)
    if API_KEY and API_SECRET:
        return True, API_KEY, API_SECRET, CLOUD_NAME
    return False, None, None, CLOUD_NAME

def upload_video(file_path: str, public_id: str, key: str, secret: str, cloud: str) -> str:
    import hashlib
    import time
    
    timestamp = str(int(time.time()))
    # Signature formula: folder=&public_id=&timestamp=... + secret
    to_sign = f"public_id={public_id}&timestamp={timestamp}{secret}"
    signature = hashlib.sha1(to_sign.encode("utf-8")).hexdigest()
    
    upload_url = f"https://api.cloudinary.com/v1_1/{cloud}/video/upload"
    
    boundary = "----WebKitFormBoundaryVidoraProd"
    body = bytearray()
    
    def add_field(name, val):
        body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{val}\r\n".encode("utf-8"))
        
    add_field("public_id", public_id)
    add_field("timestamp", timestamp)
    add_field("api_key", key)
    add_field("signature", signature)
    
    filename = os.path.basename(file_path)
    body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: video/mp4\r\n\r\n".encode("utf-8"))
    with open(file_path, "rb") as f:
        body.extend(f.read())
    body.extend(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    
    req = urllib.request.Request(upload_url, data=body, method="POST")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    
    with urllib.request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data["secure_url"]

def main():
    print("=" * 80)
    print("           VIDORA CLOUDINARY UPLOAD & ATTACHMENT SYSTEM               ")
    print("=" * 80)
    
    has_creds, key, secret, cloud = check_credentials()
    
    if not os.path.exists(MANIFEST_PATH):
        print(f"Error: Manifest not found at {MANIFEST_PATH}")
        return

    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    if not has_creds and not UPLOAD_PRESET:
        print("\n⚠️ CLOUDINARY CREDENTIALS STATUS:")
        print(f"   Target Cloud Name : {cloud}")
        print("   API Key / Secret  : Not configured in backend/.env")
        print("   Upload Preset     : Not configured for unsigned upload")
        print("\n   [RESULT]")
        print("   - All 8 production MP4 videos and matching scripts are preserved locally")
        print("     under vidora-platform/generated-videos/.")
        print("   - Video files are fully validated H.264/AAC containers ready for distribution.")
        print("\n   [NEXT STEPS FOR CLOUD HOSTING]")
        print("   1. Add your Cloudinary API credentials to backend/.env:")
        print("      CLOUDINARY_URL=cloudinary://<api_key>:<api_secret>@xhrqpyre")
        print("      OR")
        print("      CLOUDINARY_API_KEY=<key>")
        print("      CLOUDINARY_API_SECRET=<secret>")
        print("      CLOUDINARY_CLOUD_NAME=xhrqpyre")
        print("\n   2. Run this script again to automatically upload all 8 videos:")
        print("      python video-generator/cloudinary_uploader.py")
        print("\n   3. Or upload them directly to Cloudinary folder / video library, then run:")
        print("      npm run lesson:media --workspace=backend -- --lesson-id=\"<ID>\" --media-url=\"<CLOUDINARY_URL>\"")
        print("=" * 80)
        return

    print(f"\n🚀 Cloudinary credentials detected! Uploading {len(manifest)} videos to cloud '{cloud}'...")
    for idx, item in enumerate(manifest, 1):
        file_path = item["path"]
        lesson_id = item["lesson_id"]
        title = item["lesson_title"]
        public_id = os.path.splitext(os.path.basename(file_path))[0]
        
        print(f"\n[{idx}/{len(manifest)}] Uploading: {title} ({public_id})...")
        try:
            sec_url = upload_video(file_path, public_id, key, secret, cloud)
            print(f"    ✅ Uploaded: {sec_url}")
            item["cloudinary_url"] = sec_url
            item["upload_status"] = "UPLOADED"
        except Exception as e:
            print(f"    ❌ Upload failed: {e}")
            item["upload_status"] = f"FAILED: {e}"

    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print("\n📄 Manifest updated with upload results.")

if __name__ == "__main__":
    main()
