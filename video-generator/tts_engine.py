import os
import asyncio
import edge_tts
import subprocess
import imageio_ffmpeg

FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()

async def generate_speech_async(text: str, output_path: str, voice: str = "en-IN-NeerjaNeural", rate: str = "-2%"):
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    communicate = edge_tts.Communicate(text, voice, rate=rate)
    await communicate.save(output_path)
    return output_path

def generate_speech(text: str, output_path: str, voice: str = "en-IN-NeerjaNeural", rate: str = "-2%") -> float:
    """Generates speech and returns exact audio duration in seconds."""
    asyncio.run(generate_speech_async(text, output_path, voice, rate))
    return get_media_duration(output_path)

def get_media_duration(media_path: str) -> float:
    """Uses ffmpeg to probe media duration."""
    cmd = [FFMPEG_EXE, "-i", media_path]
    res = subprocess.run(cmd, stderr=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    # Parse Duration: 00:00:15.34
    for line in res.stderr.splitlines():
        if "Duration:" in line:
            parts = line.split("Duration:")[1].split(",")[0].strip().split(":")
            hours = float(parts[0])
            mins = float(parts[1])
            secs = float(parts[2])
            return hours * 3600 + mins * 60 + secs
    return 10.0 # fallback default
