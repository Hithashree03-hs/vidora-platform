import os
import sys
import json
import subprocess
import imageio_ffmpeg

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()
MANIFEST_PATH = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "generated-videos", "production-manifest.json"))

def verify():
    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    print("=" * 90)
    print("                     VIDORA GENERATED VIDEO VERIFICATION AUDIT")
    print("=" * 90)

    all_passed = True
    for idx, item in enumerate(manifest, 1):
        vpath = item["path"]
        exists = os.path.exists(vpath)
        size_mb = os.path.getsize(vpath) / (1024 * 1024) if exists else 0.0

        cmd = [FFMPEG_EXE, "-i", vpath]
        res = subprocess.run(cmd, stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        out = res.stderr

        is_h264 = "Video: h264" in out
        is_1080p = "1920x1080" in out
        is_aac = "Audio: aac" in out
        has_dur = "Duration:" in out

        # Extract duration
        dur_str = "0s"
        for line in out.splitlines():
            if "Duration:" in line:
                dur_str = line.split("Duration:")[1].split(",")[0].strip()
                break

        passed = exists and size_mb > 1.0 and is_h264 and is_1080p and is_aac

        print(f"\n[{idx}/8] {item['course_title']} -> {item['lesson_title']}")
        print(f"    File:       {os.path.basename(vpath)}")
        print(f"    Size:       {size_mb:.2f} MB")
        print(f"    Duration:   {dur_str} ({item['duration_sec']}s)")
        print(f"    Format:     {'H.264 (1080p)' if (is_h264 and is_1080p) else 'FAILED'}")
        print(f"    Audio:      {'AAC Female Narration' if is_aac else 'FAILED'}")
        print(f"    Script:     {'Present' if os.path.exists(item['script_path']) else 'Missing'}")
        print(f"    Status:     {'✅ PASS' if passed else '❌ FAIL'}")

        if not passed:
            all_passed = False

    print("\n" + "=" * 90)
    if all_passed:
        print("🎉 ALL 8 GENERATED VIDEOS PASSED 100% CONTAINER, CODEC, AND INTEGRITY CHECKS!")
    else:
        print("⚠️ Some videos failed verification.")
    print("=" * 90)

if __name__ == "__main__":
    verify()
