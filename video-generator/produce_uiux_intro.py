import os
import sys
import tempfile
import imageio_ffmpeg
from tts_engine import generate_speech
from slide_designer import render_slide
from video_assembler import probe_video
import subprocess

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

FFMPEG_EXE = imageio_ffmpeg.get_ffmpeg_exe()

UIUX_INTRO_LESSON = {
    "course_id": "cmv58mxv2000ezjfol0z91f0c",
    "course_title": "UI/UX Design Fundamentals",
    "lesson_id": "cmv58nseg000izjyklzcyewtn",
    "lesson_title": "Introduction to UI/UX",
    "relative_output_path": "ui-ux-design-fundamentals/01-introduction-to-ui-ux.mp4",
    "slides": [
        {
            "section_title": "Welcome to UI/UX Design Fundamentals",
            "section_subtitle": "The Discipline of Human-Centered Product Creation",
            "bullets": [
                "Every digital product you interact with is shaped by two interconnected disciplines: UI and UX.",
                "UI focuses on the visual, aesthetic, and tactile touchpoints of an application.",
                "UX architects the broader journey, emotional clarity, and friction-free problem solving.",
                "Mastering both allows you to create software that is not only visually stunning, but deeply intuitive."
            ],
            "callout_text": "Good design is obvious. Great design is transparent.",
            "diagram_type": "ui_vs_ux",
            "narration": "Hello and welcome to UI UX Design Fundamentals on Vidora. In this comprehensive lesson, we will uncover what User Interface and User Experience design truly mean, dissect how they work together, and explore how world-class product teams craft digital experiences that people love to use."
        },
        {
            "section_title": "What is User Interface (UI) Design?",
            "section_subtitle": "The Visual Language and Interactive Elements",
            "bullets": [
                "UI is everything the user sees, touches, clicks, and directly interacts with on screen.",
                "Visual components include typography hierarchies, color palettes, spacing grids, buttons, and iconography.",
                "Interaction design establishes micro-animations, loading indicators, hover states, and transitions.",
                "A great UI builds immediate visual trust, brand credibility, and delightful emotional engagement."
            ],
            "callout_text": "UI transforms abstract functional features into a clear, inviting visual conversation with your user.",
            "diagram_type": "ui_vs_ux",
            "narration": "Let us start by defining User Interface design. UI is the visual layer through which humans converse with technology. It spans color palettes, typography scales, button shapes, iconography, and fluid animations. When an interface has strong visual polish and balanced whitespace, users instinctively trust the software."
        },
        {
            "section_title": "What is User Experience (UX) Design?",
            "section_subtitle": "The Architecture of User Journeys and Feelings",
            "bullets": [
                "UX encompasses the complete end-to-end journey a person experiences when solving a problem.",
                "It starts with deep user research: identifying pain points, mental models, and unstated frustrations.",
                "Information architecture organizes content logically so navigation feels effortless and second nature.",
                "UX is measured through usability metrics: task completion rate, time-on-task, and error reduction."
            ],
            "callout_text": "If an app looks gorgeous but leaves users confused or frustrated, the UX has failed.",
            "diagram_type": "ui_vs_ux",
            "narration": "Now, let us examine User Experience design. UX is not just about what is on a single screen; it is about how a person feels throughout their entire journey. UX designers conduct user interviews, map mental models, eliminate cognitive friction, and ensure that reaching the user's ultimate goal requires the fewest obstacles possible."
        },
        {
            "section_title": "Comparing UI and UX in Practice",
            "section_subtitle": "Two Complementary Sides of the Same Coin",
            "bullets": [
                "The Ketchup Bottle Analogy: The classic glass bottle has iconic UI; the upside-down squeezable bottle revolutionized UX.",
                "E-Commerce Checkout: Beautiful illustrations and sleek buttons are UI; 1-click checkout and clear shipping dates are UX.",
                "A car's paint, leather seats, and digital dashboard are UI; the handling, safety rating, and turn radius are UX.",
                "UI without UX is art without function; UX without UI is a wireframe without delight."
            ],
            "callout_text": "UI and UX are not competing disciplines; they are interdependent partners in product success.",
            "diagram_type": "ui_vs_ux",
            "narration": "To truly understand the difference between UI and UX, think of an e-commerce checkout. The vibrant colors, elegant buttons, and crisp typography represent the UI. But whether the checkout remembers your address, supports one-click payment, and clearly explains delivery fees is the UX. You cannot have a world-class product without excellence in both."
        },
        {
            "section_title": "User-Centered Design (UCD)",
            "section_subtitle": "The 5-Stage Human-Centered Product Lifecycle",
            "bullets": [
                "Stage 1: Empathize — Understand the target audience through interviews, surveys, and contextual observation.",
                "Stage 2: Define — Synthesize research into clear problem statements, personas, and success criteria.",
                "Stage 3: Ideate — Brainstorm diverse concepts without premature judgment or technical constraints.",
                "Stage 4: Prototype — Build low to high-fidelity models ranging from paper sketches to interactive flows.",
                "Stage 5: Test — Put prototypes in front of real users, gather objective feedback, and iterate."
            ],
            "callout_text": "UCD is an iterative loop, not a one-way waterfall. Never assume you know what the user wants without testing.",
            "diagram_type": "ucd_cycle",
            "narration": "Great design is never born from guesswork. It follows the User-Centered Design framework. We start by empathizing with real users, defining their exact pain points, ideating innovative solutions, building realistic prototypes, and testing them rigorously. Each round of testing teaches us what to improve."
        },
        {
            "section_title": "Mastering Visual Hierarchy",
            "section_subtitle": "Organizing Information by Importance and Cognitive Flow",
            "bullets": [
                "Scale: Primary headings command attention first, followed by subheadings and supporting body text.",
                "Contrast: Vibrant accent colors indicate primary actions, while neutral tones recede into the background.",
                "The 60-30-10 Rule: 60% dominant background, 30% secondary structure, and 10% high-contrast accent.",
                "Reading Patterns: Western digital users naturally scan in F-Patterns for text and Z-Patterns for landing pages.",
                "Proximity: Elements placed close together are instinctively perceived by human psychology as related."
            ],
            "callout_text": "If everything on your screen shouts for attention, your user will hear nothing.",
            "diagram_type": "wireframe_mockup",
            "narration": "Visual hierarchy is the secret behind clean interfaces. By using deliberate differences in font scale, high-contrast action colors, and generous whitespace, you guide the user's eyes naturally across the screen. Applying natural scanning patterns like the F and Z patterns ensures key information is absorbed instantly."
        },
        {
            "section_title": "Consistency & Design Systems",
            "section_subtitle": "Scalability, Predictability, and Design Tokens",
            "bullets": [
                "External Consistency: Conform to established web conventions so users do not have to re-learn basic controls.",
                "Internal Consistency: Ensure button states, typography, padding, and corner radii match across all screens.",
                "Design Tokens: Store foundational design choices as variables for colors, spacing (4px/8px grids), and typography.",
                "Component Libraries: Build reusable, accessible components like modals, dropdowns, inputs, and toast alerts."
            ],
            "callout_text": "Consistency builds user confidence. Predictable interfaces feel effortless to navigate.",
            "diagram_type": "wireframe_mockup",
            "narration": "Consistency is what makes digital products feel mature and polished. By defining design systems with mathematical 8-pixel spacing grids, standardized color tokens, and reusable components, teams ensure that every button, input, and modal behaves predictably throughout the entire application."
        },
        {
            "section_title": "Usability Principles & Cognitive Load",
            "section_subtitle": "Designing for Human Psychology and Mental Models",
            "bullets": [
                "Visibility of System Status: Provide instant feedback for actions like loading spinners, progress bars, and toast messages.",
                "Error Prevention: Restrict invalid inputs and provide confirmation dialogs before irreversible destructive actions.",
                "User Control & Freedom: Always provide clear cancel buttons, back navigation, and undo shortcuts.",
                "Hick's Law: The time it takes to make a decision increases logarithmically with the number of choices.",
                "Miller's Law: The average person can only hold around 7 items in working memory. Chunk content smartly."
            ],
            "callout_text": "Do not make users think. Minimize cognitive load at every stage of interaction.",
            "diagram_type": "usability_matrix",
            "narration": "Usability is rooted in human psychology. Jakob Nielsen's heuristics remind us to keep users informed with real-time feedback, prevent errors before they happen, and provide emergency exits like undo buttons. Remembering Hick's Law and Miller's Law helps us avoid overwhelming our users with too many simultaneous choices."
        },
        {
            "section_title": "Digital Accessibility (a11y)",
            "section_subtitle": "Inclusive Design Standards for Diverse Abilities",
            "bullets": [
                "Accessibility ensures people with visual, motor, auditory, or cognitive impairments can use software equitably.",
                "WCAG 2.1 AA Compliance: Requires a minimum contrast ratio of 4.5 to 1 for standard text against its background.",
                "Keyboard Navigation: All interactive elements must be accessible via Tab, Enter, and Arrow keys with clear focus rings.",
                "Semantic Screen Reader Support: Use native HTML elements and descriptive ARIA labels for dynamic controls.",
                "Touch Target Sizes: Mobile touch targets must be at least 44 by 44 CSS pixels to prevent accidental taps."
            ],
            "callout_text": "Designing for accessibility is not a feature; it is a fundamental human right in software engineering.",
            "diagram_type": "accessibility_checklist",
            "narration": "Accessibility, or a11y, is essential for every digital product. By complying with WCAG 2.1 AA standards, ensuring a minimum 4.5 to 1 contrast ratio, supporting full keyboard navigation, and maintaining generous 44-pixel touch targets, we ensure our applications are welcoming and usable for everyone."
        },
        {
            "section_title": "Case Study 1: Accessible Login Screen",
            "section_subtitle": "Applying UI and UX Principles to Everyday Workflows",
            "bullets": [
                "Single-Column Layout: Keeps the cognitive focus centered and minimizes distraction.",
                "Persistent Labels: Avoid using placeholder text as labels; placeholders disappear when the user begins typing.",
                "Inline Error Validation: Display helpful error messages directly beside the relevant field in real time.",
                "Show/Hide Password Toggle: Reduces login failures by allowing users to verify their typing easily.",
                "Social Authentication: Offer one-click OAuth options like Google to reduce password fatigue."
            ],
            "callout_text": "A login screen is often the user's first impression. Make it welcoming, frictionless, and secure.",
            "diagram_type": "login_case_study",
            "narration": "Let us examine our first real-world case study: designing an accessible login screen. We utilize a clean single-column layout, persistent input labels, and clear inline validation. Adding a password visibility toggle drastically reduces user errors, while a prominent, accessible sign-in button guides the user forward effortlessly."
        },
        {
            "section_title": "Case Study 2: Interactive Analytics Dashboard",
            "section_subtitle": "Balancing Information Density with Visual Clarity",
            "bullets": [
                "Summary KPI Cards: Place top-level metrics across the top with clear trend indicators (+12% this week).",
                "Progressive Disclosure: Show the most critical high-level data first, allowing users to drill down for details.",
                "Meaningful Data Visualizations: Choose charts that communicate trends clearly without 3D clutter or distracting decoration.",
                "Contextual Filters: Provide intuitive date range pickers and category dropdowns directly above content.",
                "Responsive Adaptation: Ensure dashboard cards stack smoothly from wide desktop monitors down to mobile screens."
            ],
            "callout_text": "Dashboards should answer questions at a glance, not force users to search through visual clutter.",
            "diagram_type": "dashboard_case_study",
            "narration": "Our second case study explores designing an analytics dashboard. Here, information density must be balanced with visual breathing room. We place summary KPI cards across the top, incorporate smooth trend charts with contextual time filtering, and ensure the entire layout adapts gracefully across tablet and desktop form factors."
        },
        {
            "section_title": "Summary & Design Mindset",
            "section_subtitle": "Thinking Like a Modern Product Designer",
            "bullets": [
                "UI provides visual beauty, brand trust, and tactile delight.",
                "UX provides logical flow, friction elimination, and emotional satisfaction.",
                "Always design through the User-Centered Design lifecycle: Empathize, Define, Ideate, Prototype, and Test.",
                "Up next: In Lesson 2, we will create Wireframes and Interactive Prototypes step by step!"
            ],
            "callout_text": "Fall in love with the user's problem, not your first solution. Great design is an ongoing conversation.",
            "diagram_type": "ui_vs_ux",
            "narration": "To summarize this foundational lesson: UI and UX are the dual wings of great software engineering. By centering your decisions around the user, enforcing strong visual hierarchy, respecting accessibility guidelines, and testing early, you can create extraordinary products. In our next lesson, we will build Wireframes and Prototypes together. Thank you for learning with Vidora!"
        }
    ]
}

def produce_uiux_intro():
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "generated-videos"))
    output_mp4 = os.path.join(base_dir, UIUX_INTRO_LESSON["relative_output_path"])
    script_txt = os.path.splitext(output_mp4)[0] + "-script.txt"
    os.makedirs(os.path.dirname(output_mp4), exist_ok=True)

    print("================================================================================")
    print("      PRODUCING ORIGINAL LESSON VIDEO: Introduction to UI/UX                    ")
    print("================================================================================")
    print(f"Course: {UIUX_INTRO_LESSON['course_title']}")
    print(f"Lesson: {UIUX_INTRO_LESSON['lesson_title']}")
    print(f"Output: {output_mp4}")
    print(f"Script: {script_txt}")

    # Save script
    with open(script_txt, "w", encoding="utf-8") as f:
        f.write("================================================================================\n")
        f.write(f"COURSE: {UIUX_INTRO_LESSON['course_title']} (ID: {UIUX_INTRO_LESSON['course_id']})\n")
        f.write(f"LESSON: {UIUX_INTRO_LESSON['lesson_title']} (ID: {UIUX_INTRO_LESSON['lesson_id']})\n")
        f.write("================================================================================\n\n")
        for idx, slide in enumerate(UIUX_INTRO_LESSON["slides"], 1):
            f.write(f"--- [PART {idx}: {slide['section_title']} - {slide['section_subtitle']}] ---\n")
            f.write("KEY POINTS:\n")
            for b in slide["bullets"]:
                f.write(f"  * {b}\n")
            if slide.get("callout_text"):
                f.write(f"TIP: {slide['callout_text']}\n")
            f.write("\nNARRATION (Voice: en-IN-NeerjaNeural):\n")
            f.write(f"\"{slide['narration']}\"\n\n")

    temp_dir = tempfile.mkdtemp(prefix="vidora_uiux_intro_")
    slides = UIUX_INTRO_LESSON["slides"]
    total_slides = len(slides)
    segment_files = []

    for idx, slide in enumerate(slides, 1):
        print(f"[{idx}/{total_slides}] Narration: {slide['section_title']}...")
        audio_path = os.path.join(temp_dir, f"audio_{idx:02d}.mp3")
        dur = generate_speech(slide["narration"], audio_path, voice="en-IN-NeerjaNeural", rate="-3%")
        target_dur = dur + 0.4

        slide_png = os.path.join(temp_dir, f"slide_{idx:02d}.png")
        render_slide(
            course_title=UIUX_INTRO_LESSON["course_title"],
            lesson_title=UIUX_INTRO_LESSON["lesson_title"],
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
            output_path=slide_png
        )

        segment_mp4 = os.path.join(temp_dir, f"seg_{idx:02d}.mp4")
        cmd = [
            FFMPEG_EXE, "-y",
            "-loop", "1", "-i", slide_png,
            "-i", audio_path,
            "-c:v", "libx264", "-tune", "stillimage",
            "-c:a", "aac", "-b:a", "192k",
            "-pix_fmt", "yuv420p",
            "-t", str(target_dur),
            segment_mp4
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        segment_files.append(segment_mp4)

    concat_txt = os.path.join(temp_dir, "concat.txt")
    with open(concat_txt, "w", encoding="utf-8") as f:
        for seg in segment_files:
            f.write(f"file '{seg.replace(chr(92), '/')}'\n")

    print(f"Concatenating {total_slides} segments into final MP4...")
    concat_cmd = [
        FFMPEG_EXE, "-y",
        "-f", "concat", "-safe", "0",
        "-i", concat_txt,
        "-c:v", "libx264", "-preset", "medium", "-crf", "23",
        "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart",
        output_mp4
    ]
    subprocess.run(concat_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

    probe = probe_video(output_mp4)
    print("=" * 80)
    print("✅ PRODUCTION COMPLETE FOR INTRODUCTION TO UI/UX")
    print(f"   File:       {output_mp4}")
    print(f"   Size:       {probe['size_bytes'] / (1024*1024):.2f} MB")
    print(f"   Duration:   {probe['duration_sec']} seconds ({probe['duration_sec']/60:.2f} minutes)")
    print(f"   Resolution: {probe['resolution']}")
    print(f"   Video:      {probe['video_codec']}")
    print(f"   Audio:      {probe['audio_codec']}")
    print("=" * 80)
    return probe

if __name__ == "__main__":
    produce_uiux_intro()
