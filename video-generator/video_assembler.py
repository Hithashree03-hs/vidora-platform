import os
import sys
import subprocess
import tempfile
import hashlib
import imageio_ffmpeg
from tts_engine import generate_speech, get_media_duration
from slide_designer import render_slide

# Ensure utf-8 stdout on Windows
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()

def probe_video(video_path: str) -> dict:
    cmd = [FFMPEG_EXE, "-i", video_path]
    res = subprocess.run(cmd, stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    out = res.stderr
    
    info = {
        "path": video_path,
        "size_bytes": os.path.getsize(video_path),
        "duration_sec": 0.0,
        "has_video": "Video: h264" in out or "Video:" in out,
        "has_audio": "Audio: aac" in out or "Audio:" in out,
        "resolution": "1920x1080" if "1920x1080" in out else "unknown",
        "video_codec": "h264" if "h264" in out else "unknown",
        "audio_codec": "aac" if "aac" in out else "unknown"
    }
    
    for line in out.splitlines():
        if "Duration:" in line:
            parts = line.split("Duration:")[1].split(",")[0].strip().split(":")
            info["duration_sec"] = round(float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2]), 2)
            break
            
    return info

def assemble_lesson_video(lesson_def: dict, output_mp4_path: str) -> dict:
    os.makedirs(os.path.dirname(output_mp4_path), exist_ok=True)
    temp_dir = tempfile.mkdtemp(prefix="vidora_prod_")
    
    course_title = lesson_def["course_title"]
    lesson_title = lesson_def["lesson_title"]
    slides = lesson_def["slides"]
    total_slides = len(slides)
    
    segment_files = []
    print(f"\n🎬 Starting production for: {course_title} -> {lesson_title}")
    print(f"   Total slides: {total_slides}")

    for idx, slide in enumerate(slides, 1):
        print(f"   [{idx}/{total_slides}] Synthesizing narration: {slide['section_title']}...")
        audio_path = os.path.join(temp_dir, f"audio_{idx:02d}.mp3")
        duration = generate_speech(slide["narration"], audio_path, voice="en-IN-NeerjaNeural", rate="-3%")
        # Add a gentle 0.4s breathing pause after narration
        target_duration = duration + 0.4
        
        slide_img_path = os.path.join(temp_dir, f"slide_{idx:02d}.png")
        render_slide(
            course_title=course_title,
            lesson_title=lesson_title,
            slide_index=idx,
            total_slides=total_slides,
            section_title=slide["section_title"],
            section_subtitle=slide["section_subtitle"],
            bullets=slide["bullets"],
            callout_text=slide.get("callout_text"),
            code_filename=slide.get("code_filename"),
            code_lines=slide.get("code_lines"),
            diagram_type=slide.get("diagram_type"),
            caption_text=slide["narration"],
            output_path=slide_img_path
        )
        
        # Encode segment MP4
        segment_mp4 = os.path.join(temp_dir, f"seg_{idx:02d}.mp4")
        cmd = [
            FFMPEG_EXE, "-y",
            "-loop", "1", "-i", slide_img_path,
            "-i", audio_path,
            "-c:v", "libx264", "-tune", "stillimage",
            "-c:a", "aac", "-b:a", "192k",
            "-pix_fmt", "yuv420p",
            "-t", str(target_duration),
            segment_mp4
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        segment_files.append(segment_mp4)

    # Write concat list
    concat_txt_path = os.path.join(temp_dir, "concat.txt")
    with open(concat_txt_path, "w", encoding="utf-8") as f:
        for seg in segment_files:
            escaped = seg.replace("\\", "/")
            f.write(f"file '{escaped}'\n")

    print(f"   🔗 Concatenating {len(segment_files)} segments into {output_mp4_path}...")
    concat_cmd = [
        FFMPEG_EXE, "-y",
        "-f", "concat", "-safe", "0",
        "-i", concat_txt_path,
        "-c", "copy",
        output_mp4_path
    ]
    subprocess.run(concat_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

    # Verification
    probe = probe_video(output_mp4_path)
    
    # Calculate sha256
    with open(output_mp4_path, "rb") as f:
        sha256 = hashlib.sha256(f.read()).hexdigest()
    probe["sha256"] = sha256
    probe["course_id"] = lesson_def["course_id"]
    probe["course_title"] = course_title
    probe["lesson_id"] = lesson_def["lesson_id"]
    probe["lesson_title"] = lesson_title
    
    print(f"   ✅ Finished! Duration: {probe['duration_sec']}s, Size: {probe['size_bytes'] / (1024*1024):.2f} MB")
    print(f"      Video: {probe['video_codec']} ({probe['resolution']}), Audio: {probe['audio_codec']}")
    
    return probe
