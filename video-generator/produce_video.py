import os
import sys
import json
import argparse
from lesson_definitions import LESSONS
from video_assembler import assemble_lesson_video

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

BASE_OUTPUT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "generated-videos"))
MANIFEST_PATH = os.path.join(BASE_OUTPUT_DIR, "production-manifest.json")

def save_lesson_script(lesson_def: dict, script_path: str):
    os.makedirs(os.path.dirname(script_path), exist_ok=True)
    with open(script_path, "w", encoding="utf-8") as f:
        f.write(f"================================================================================\n")
        f.write(f"COURSE: {lesson_def['course_title']} (ID: {lesson_def['course_id']})\n")
        f.write(f"LESSON: {lesson_def['lesson_title']} (ID: {lesson_def['lesson_id']})\n")
        f.write(f"================================================================================\n\n")
        for idx, slide in enumerate(lesson_def["slides"], 1):
            f.write(f"--- [PART {idx}: {slide['section_title']} - {slide['section_subtitle']}] ---\n")
            f.write("KEY POINTS:\n")
            for b in slide["bullets"]:
                f.write(f"  * {b}\n")
            if slide.get("callout_text"):
                f.write(f"TIP: {slide['callout_text']}\n")
            f.write("\nNARRATION (Voice: en-IN-NeerjaNeural):\n")
            f.write(f"\"{slide['narration']}\"\n\n")

def produce_single(lesson_index: int) -> dict:
    lesson_def = LESSONS[lesson_index]
    output_mp4 = os.path.join(BASE_OUTPUT_DIR, lesson_def["relative_output_path"])
    script_txt = os.path.splitext(output_mp4)[0] + "-script.txt"
    
    save_lesson_script(lesson_def, script_txt)
    probe = assemble_lesson_video(lesson_def, output_mp4)
    probe["script_path"] = script_txt
    probe["status"] = "SUCCESS"
    return probe

def update_manifest(records: list[dict]):
    existing = []
    if os.path.exists(MANIFEST_PATH):
        try:
            with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
                existing = json.load(f)
        except Exception:
            existing = []
            
    # Merge by lesson_id
    records_by_id = {r["lesson_id"]: r for r in records}
    merged = []
    seen = set()
    for item in existing:
        lid = item.get("lesson_id")
        if lid in records_by_id:
            merged.append(records_by_id[lid])
            seen.add(lid)
        else:
            merged.append(item)
    for lid, rec in records_by_id.items():
        if lid not in seen:
            merged.append(rec)
            
    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        json.dump(merged, f, indent=2)
    print(f"\n📄 Updated production manifest: {MANIFEST_PATH}")

def main():
    parser = argparse.ArgumentParser(description="Vidora Automated Video Production Engine")
    parser.add_argument("--single", type=int, help="Index of single lesson to produce (0-7)", default=None)
    parser.add_argument("--all", action="store_true", help="Produce all 8 lessons")
    args = parser.parse_args()

    if args.single is not None:
        idx = args.single
        print(f"Producing single lesson at index {idx}...")
        rec = produce_single(idx)
        update_manifest([rec])
    elif args.all:
        print(f"Producing all {len(LESSONS)} lessons...")
        records = []
        for i in range(len(LESSONS)):
            rec = produce_single(i)
            records.append(rec)
            update_manifest(records)
    else:
        print("Please specify --single <index> or --all")

if __name__ == "__main__":
    main()
