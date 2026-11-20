"""Create readable WebVTT captions from Vidora's narration and rendered audio.

The lesson video generator speaks each slide's narration as one audio segment and
leaves a clear pause between slides. This script uses those pauses as hard timing
boundaries, then uses sentence pauses when the audio provides them. Caption text
comes from the narration source, so it is not invented from the visuals.
"""

from __future__ import annotations

import itertools
import re
import shutil
import subprocess
from pathlib import Path

import imageio_ffmpeg

from lesson_definitions import LESSONS


ROOT = Path(__file__).resolve().parents[1]
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
PUBLIC_SUBTITLES = ROOT / "frontend" / "public" / "subtitles"
DIST_SUBTITLES = ROOT / "frontend" / "dist" / "subtitles"
SLIDE_PAUSE_SECONDS = 1.4
SENTENCE_PAUSE_MIN_SECONDS = 0.65
CAPTION_MAX_CHARACTERS = 74


def _timestamp(seconds: float) -> str:
    milliseconds = max(0, round(seconds * 1000))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds_part, milliseconds = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds_part:02d}.{milliseconds:03d}"


def _audio_silences(video_path: Path) -> tuple[list[tuple[float, float]], float]:
    result = subprocess.run(
        [
            FFMPEG,
            "-hide_banner",
            "-i",
            str(video_path),
            "-af",
            "silencedetect=noise=-30dB:d=0.25",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"Unable to analyze audio in {video_path.name}: {result.stderr[-500:]}")

    duration_match = re.search(r"Duration:\s*(\d+):(\d+):([\d.]+)", result.stderr)
    if not duration_match:
        raise RuntimeError(f"Unable to read video duration for {video_path.name}.")
    duration = int(duration_match.group(1)) * 3600 + int(duration_match.group(2)) * 60 + float(duration_match.group(3))

    silences: list[tuple[float, float]] = []
    active_start: float | None = None
    for line in result.stderr.splitlines():
        start_match = re.search(r"silence_start:\s*([\d.]+)", line)
        if start_match:
            active_start = float(start_match.group(1))
        end_match = re.search(r"silence_end:\s*([\d.]+)", line)
        if end_match and active_start is not None:
            silences.append((active_start, float(end_match.group(1))))
            active_start = None
    if active_start is not None:
        silences.append((active_start, duration))
    return silences, duration


def _speech_blocks(silences: list[tuple[float, float]], duration: float) -> list[tuple[float, float]]:
    activity: list[tuple[float, float]] = []
    cursor = 0.0
    for silence_start, silence_end in silences:
        if silence_start - cursor > 0.12:
            activity.append((cursor, silence_start))
        cursor = max(cursor, silence_end)
    if duration - cursor > 0.12:
        activity.append((cursor, duration))

    blocks: list[list[float]] = []
    for start, end in activity:
        if blocks and start - blocks[-1][1] < SLIDE_PAUSE_SECONDS:
            blocks[-1][1] = end
        else:
            blocks.append([start, end])
    return [(start, end) for start, end in blocks if end > start]


def _sentences(narration: str) -> list[str]:
    return [part.strip() for part in re.split(r"(?<=[.!?])\s+", narration.strip()) if part.strip()]


def _word_count(text: str) -> int:
    return max(1, len(re.findall(r"\S+", text)))


def _caption_chunks(sentence: str) -> list[str]:
    words = sentence.split()
    chunks: list[str] = []
    current: list[str] = []
    current_length = 0
    for word in words:
        next_length = current_length + len(word) + (1 if current else 0)
        if current and next_length > CAPTION_MAX_CHARACTERS:
            chunks.append(" ".join(current))
            current = [word]
            current_length = len(word)
        else:
            current.append(word)
            current_length = next_length
    if current:
        chunks.append(" ".join(current))
    return chunks or [sentence]


def _sentence_windows(
    sentences: list[str],
    block: tuple[float, float],
    silences: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    start, end = block
    if len(sentences) <= 1:
        return [(start, end)]

    candidates = [
        (silence_start, silence_end)
        for silence_start, silence_end in silences
        if start < silence_start < silence_end < end
        and SENTENCE_PAUSE_MIN_SECONDS <= silence_end - silence_start < SLIDE_PAUSE_SECONDS
    ]
    boundary_count = len(sentences) - 1
    if len(candidates) < boundary_count:
        weights = [_word_count(sentence) for sentence in sentences]
        total = sum(weights)
        windows: list[tuple[float, float]] = []
        cursor = start
        consumed = 0
        for weight in weights:
            next_cursor = end if consumed + weight == total else start + (end - start) * (consumed + weight) / total
            windows.append((cursor, next_cursor))
            cursor = next_cursor
            consumed += weight
        return windows

    weights = [_word_count(sentence) for sentence in sentences]
    total = sum(weights)
    expected = []
    consumed = 0
    for weight in weights[:-1]:
        consumed += weight
        expected.append(consumed / total)

    best: tuple[float, tuple[tuple[float, float], ...]] | None = None
    for selection in itertools.combinations(candidates, boundary_count):
        score = sum(
            ((pause[0] - start) / (end - start) - expected[index]) ** 2
            for index, pause in enumerate(selection)
        )
        if best is None or score < best[0]:
            best = (score, selection)
    pauses = best[1] if best else tuple(candidates[:boundary_count])

    windows = []
    cursor = start
    for pause_start, pause_end in pauses:
        windows.append((cursor, pause_start))
        cursor = pause_end
    windows.append((cursor, end))
    return windows


def _caption_cues(narration: str, block: tuple[float, float], silences: list[tuple[float, float]]):
    sentences = _sentences(narration)
    windows = _sentence_windows(sentences, block, silences)
    cues: list[tuple[float, float, str]] = []
    for sentence, (start, end) in zip(sentences, windows):
        chunks = _caption_chunks(sentence)
        weights = [_word_count(chunk) for chunk in chunks]
        total = sum(weights)
        cursor = start
        consumed = 0
        for index, (chunk, weight) in enumerate(zip(chunks, weights)):
            next_cursor = end if index == len(chunks) - 1 else start + (end - start) * (consumed + weight) / total
            cues.append((cursor, next_cursor, chunk))
            cursor = next_cursor
            consumed += weight
    return cues


def make_vtt(lesson: dict, video_path: Path) -> str:
    silences, duration = _audio_silences(video_path)
    blocks = _speech_blocks(silences, duration)
    slides = lesson["slides"]
    if len(blocks) != len(slides):
        raise RuntimeError(
            f"{lesson['lesson_title']}: found {len(blocks)} spoken slide segments; expected {len(slides)}."
        )

    cues: list[tuple[float, float, str]] = []
    for slide, block in zip(slides, blocks):
        cues.extend(_caption_cues(slide["narration"], block, silences))
    cues.sort(key=lambda cue: cue[0])

    lines = [
        "WEBVTT",
        "",
        f"NOTE Narration captions aligned to the audio for {lesson['course_title']} — {lesson['lesson_title']}",
        "",
    ]
    previous_end = 0.0
    for index, (start, end, text) in enumerate(cues, 1):
        # Keep cues ordered and non-overlapping after millisecond rounding.
        start = max(start, previous_end)
        end = min(duration, max(end, start + 0.15))
        if end <= start:
            continue
        lines.extend([str(index), f"{_timestamp(start)} --> {_timestamp(end)}", text, ""])
        previous_end = end
    return "\n".join(lines)


def main() -> None:
    PUBLIC_SUBTITLES.mkdir(parents=True, exist_ok=True)
    for lesson in LESSONS:
        video_path = ROOT / "generated-videos" / lesson["relative_output_path"]
        subtitle_name = Path(lesson["relative_output_path"]).with_suffix(".vtt").name
        subtitle_path = PUBLIC_SUBTITLES / subtitle_name

        # Keep the manually reviewed Python Basics VTT intact; it is aligned
        # against the narration audio and should only be regenerated intentionally.
        if lesson["lesson_title"].strip().lower() == "python basics":
            print(f"Kept reviewed captions: {subtitle_path.name}")
            continue

        subtitle_path.write_text(make_vtt(lesson, video_path), encoding="utf-8")
        print(f"Aligned captions: {subtitle_path.name}")

    if DIST_SUBTITLES.parent.exists():
        DIST_SUBTITLES.mkdir(parents=True, exist_ok=True)
        for subtitle_path in PUBLIC_SUBTITLES.glob("*.vtt"):
            shutil.copyfile(subtitle_path, DIST_SUBTITLES / subtitle_path.name)


if __name__ == "__main__":
    main()
