import os
from PIL import Image, ImageDraw, ImageFont

# Fonts
FONT_TITLE_PATH = r"C:\Windows\Fonts\segoeui.ttf"
FONT_BOLD_PATH = r"C:\Windows\Fonts\segoeuib.ttf" if os.path.exists(r"C:\Windows\Fonts\segoeuib.ttf") else r"C:\Windows\Fonts\arialbd.ttf"
FONT_CODE_PATH = r"C:\Windows\Fonts\consola.ttf"

def get_font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()

def wrap_text(text: str, font: ImageFont.ImageFont, max_width: int, draw: ImageDraw.ImageDraw) -> list[str]:
    words = text.split()
    lines = []
    current_line = []
    for word in words:
        test_line = " ".join(current_line + [word])
        bbox = draw.textbbox((0, 0), test_line, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            current_line.append(word)
        else:
            if current_line:
                lines.append(" ".join(current_line))
            current_line = [word]
    if current_line:
        lines.append(" ".join(current_line))
    return lines

def render_slide(
    course_title: str,
    lesson_title: str,
    slide_index: int,
    total_slides: int,
    section_title: str,
    section_subtitle: str,
    bullets: list[str],
    callout_text: str | None,
    code_filename: str | None,
    code_lines: list[str] | None,
    diagram_type: str | None,
    caption_text: str,
    output_path: str,
    width: int = 1920,
    height: int = 1080
):
    img = Image.new("RGB", (width, height), (15, 23, 42)) # Slate 900
    draw = ImageDraw.Draw(img)

    f_logo = get_font(FONT_BOLD_PATH, 28)
    f_header = get_font(FONT_TITLE_PATH, 24)
    f_part = get_font(FONT_BOLD_PATH, 22)
    f_title = get_font(FONT_BOLD_PATH, 42)
    f_subtitle = get_font(FONT_TITLE_PATH, 26)
    f_body = get_font(FONT_TITLE_PATH, 24)
    f_callout = get_font(FONT_TITLE_PATH, 22)
    f_code = get_font(FONT_CODE_PATH, 22)
    f_caption = get_font(FONT_TITLE_PATH, 28)

    # 1. Top Header Bar
    draw.rectangle([0, 0, width, 90], fill=(11, 15, 25))
    draw.rectangle([0, 90, width, 92], fill=(51, 65, 85))

    # Vidora Pill Logo
    draw.rounded_rectangle([40, 20, 180, 70], radius=10, fill=(99, 102, 241)) # Indigo 500
    draw.text((58, 28), "VIDORA", font=f_logo, fill=(255, 255, 255))

    # Breadcrumb
    draw.text((210, 32), f"{course_title}   /   {lesson_title}", font=f_header, fill=(148, 163, 184))

    # Slide Tracker Pill
    part_label = f"STEP {slide_index} OF {total_slides}"
    draw.rounded_rectangle([width - 240, 24, width - 40, 66], radius=8, fill=(30, 41, 59), outline=(99, 102, 241), width=1)
    draw.text((width - 215, 32), part_label, font=f_part, fill=(129, 140, 248))

    # 2. Left Column: Core Concepts Card
    card_left = [40, 120, 930, 920]
    draw.rounded_rectangle(card_left, radius=16, fill=(24, 32, 47), outline=(51, 65, 85), width=2)

    # Section Title & Subtitle
    draw.text((70, 155), section_title, font=f_title, fill=(255, 255, 255))
    draw.text((70, 215), section_subtitle, font=f_subtitle, fill=(56, 189, 248)) # Cyan 400
    draw.rectangle([70, 255, 200, 258], fill=(99, 102, 241)) # Accent underline

    # Bullet Points with auto-wrap
    y = 285
    max_bullet_width = 800
    for bullet in bullets:
        draw.ellipse([70, y + 8, 84, y + 22], fill=(129, 140, 248)) # Accent bullet
        lines = wrap_text(bullet, f_body, max_bullet_width, draw)
        for line in lines:
            draw.text((100, y), line, font=f_body, fill=(226, 232, 240))
            y += 36
        y += 18

    # Optional Callout Box
    if callout_text:
        callout_lines = wrap_text(callout_text, f_callout, 790, draw)
        box_h = len(callout_lines) * 32 + 30
        callout_y = 900 - box_h
        draw.rounded_rectangle([70, callout_y, 900, callout_y + box_h], radius=10, fill=(30, 41, 59), outline=(99, 102, 241), width=1)
        draw.text((90, callout_y + 8), "💡 KEY TAKEAWAY:", font=get_font(FONT_BOLD_PATH, 18), fill=(245, 158, 11))
        cy = callout_y + 32
        for cl in callout_lines:
            draw.text((90, cy), cl, font=f_callout, fill=(203, 213, 225))
            cy += 30

    # 3. Right Column: Code Demonstration or Diagram
    card_right = [960, 120, 1880, 920]
    draw.rounded_rectangle(card_right, radius=16, fill=(11, 15, 25), outline=(51, 65, 85), width=2)

    if code_lines:
        # Window Header Bar
        draw.rounded_rectangle([960, 120, 1880, 175], radius=16, fill=(30, 41, 59))
        draw.rectangle([960, 160, 1880, 175], fill=(30, 41, 59)) # Flatten bottom radius
        draw.rectangle([960, 175, 1880, 177], fill=(51, 65, 85))

        # Mac dots
        draw.ellipse([985, 142, 999, 156], fill=(239, 68, 68)) # Red
        draw.ellipse([1010, 142, 1024, 156], fill=(245, 158, 11)) # Yellow
        draw.ellipse([1035, 142, 1049, 156], fill=(34, 197, 94)) # Green

        fname = code_filename or "code_demo.js"
        draw.text((1080, 137), fname, font=get_font(FONT_BOLD_PATH, 20), fill=(203, 213, 225))

        # Render code lines with basic syntax highlighting
        cy = 195
        for idx, line in enumerate(code_lines, 1):
            # Line number
            draw.text((980, cy), f"{idx:2d}", font=f_code, fill=(100, 116, 139))
            draw.rectangle([1020, cy, 1022, cy + 24], fill=(51, 65, 85)) # separator

            # Color heuristic
            lx = 1040
            stripped = line.strip()
            if stripped.startswith("//") or stripped.startswith("#"):
                draw.text((lx, cy), line, font=f_code, fill=(100, 116, 139))
            elif any(stripped.startswith(k) for k in ["const", "let", "var", "function", "async", "def", "import", "from", "class", "return", "if", "for", "while"]):
                # Highlight keyword
                parts = line.split(" ", 1)
                kw = parts[0]
                rest = parts[1] if len(parts) > 1 else ""
                draw.text((lx, cy), kw, font=f_code, fill=(192, 132, 252)) # Purple
                bx = draw.textbbox((0, 0), kw + " ", font=f_code)[2]
                draw.text((lx + bx, cy), rest, font=f_code, fill=(241, 245, 249))
            elif "<" in line and ">" in line:
                draw.text((lx, cy), line, font=f_code, fill=(56, 189, 248)) # Cyan HTML
            else:
                draw.text((lx, cy), line, font=f_code, fill=(241, 245, 249)) # White/Slate
            cy += 34
    elif diagram_type:
        render_diagram(draw, diagram_type, 960, 120, 1880, 920, f_title, f_subtitle, f_body, f_code)

    # 4. Bottom Subtitle Banner
    draw.rectangle([0, 940, width, 1070], fill=(2, 6, 23)) # Slate 950
    draw.rectangle([0, 940, width, 943], fill=(99, 102, 241)) # Top Indigo border line

    # Subtitle icon pill
    draw.rounded_rectangle([40, 960, 150, 1000], radius=6, fill=(30, 41, 59))
    draw.text((55, 968), "NARRATION", font=get_font(FONT_BOLD_PATH, 16), fill=(56, 189, 248))

    caption_lines = wrap_text(caption_text, f_caption, 1680, draw)
    cap_y = 960 if len(caption_lines) == 1 else 950
    for cl in caption_lines[:2]:
        draw.text((170, cap_y), cl, font=f_caption, fill=(255, 255, 255))
        cap_y += 38

    # 5. Progress Bar at bottom edge
    pct = slide_index / total_slides
    draw.rectangle([0, 1072, width, 1080], fill=(30, 41, 59))
    draw.rectangle([0, 1072, int(width * pct), 1080], fill=(99, 102, 241))

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    img.save(output_path)
    return output_path

def render_diagram(draw: ImageDraw.ImageDraw, diagram_type: str, x1: int, y1: int, x2: int, y2: int, f_title, f_sub, f_body, f_code):
    cx = (x1 + x2) // 2
    cy = (y1 + y2) // 2

    if diagram_type == "client_server":
        draw.text((x1 + 60, y1 + 50), "Architecture Flow: Client-Server Model", font=f_sub, fill=(56, 189, 248))
        # Client box
        draw.rounded_rectangle([x1 + 60, y1 + 160, x1 + 280, y1 + 320], radius=12, fill=(30, 41, 59), outline=(99, 102, 241), width=2)
        draw.text((x1 + 90, y1 + 200), "Client Browser", font=f_sub, fill=(255, 255, 255))
        draw.text((x1 + 90, y1 + 245), "HTML / CSS / JS", font=f_body, fill=(148, 163, 184))

        # Arrow right
        draw.line([x1 + 290, y1 + 240, x1 + 530, y1 + 240], fill=(56, 189, 248), width=3)
        draw.text((x1 + 330, y1 + 205), "HTTP Request", font=f_code, fill=(56, 189, 248))

        # Server box
        draw.rounded_rectangle([x1 + 540, y1 + 160, x1 + 840, y1 + 320], radius=12, fill=(30, 41, 59), outline=(34, 197, 94), width=2)
        draw.text((x1 + 580, y1 + 200), "Web Server / API", font=f_sub, fill=(255, 255, 255))
        draw.text((x1 + 580, y1 + 245), "Node.js / Express", font=f_body, fill=(148, 163, 184))

        # Arrow down to DB
        draw.line([x1 + 690, y1 + 330, x1 + 690, y1 + 470], fill=(245, 158, 11), width=3)
        draw.text((x1 + 710, y1 + 390), "SQL Query", font=f_code, fill=(245, 158, 11))

        # Database box
        draw.rounded_rectangle([x1 + 540, y1 + 480, x1 + 840, y1 + 640], radius=12, fill=(30, 41, 59), outline=(245, 158, 11), width=2)
        draw.text((x1 + 580, y1 + 520), "Database", font=f_sub, fill=(255, 255, 255))
        draw.text((x1 + 580, y1 + 565), "PostgreSQL Storage", font=f_body, fill=(148, 163, 184))

        # Arrow back left
        draw.line([x1 + 530, y1 + 280, x1 + 290, y1 + 280], fill=(34, 197, 94), width=3)
        draw.text((x1 + 330, y1 + 285), "JSON / HTML Response", font=f_code, fill=(34, 197, 94))

    elif diagram_type == "box_model":
        draw.text((x1 + 60, y1 + 50), "The CSS Box Model", font=f_sub, fill=(56, 189, 248))
        # Margin
        draw.rounded_rectangle([x1 + 60, y1 + 130, x2 - 60, y2 - 80], radius=16, fill=(251, 146, 60, 50), outline=(251, 146, 60), width=2)
        draw.text((x1 + 80, y1 + 145), "MARGIN (Outer Spacing)", font=f_code, fill=(251, 146, 60))

        # Border
        draw.rounded_rectangle([x1 + 120, y1 + 190, x2 - 120, y2 - 130], radius=12, fill=(250, 204, 21, 50), outline=(250, 204, 21), width=2)
        draw.text((x1 + 140, y1 + 205), "BORDER", font=f_code, fill=(250, 204, 21))

        # Padding
        draw.rounded_rectangle([x1 + 180, y1 + 250, x2 - 180, y2 - 180], radius=10, fill=(74, 222, 128, 50), outline=(74, 222, 128), width=2)
        draw.text((x1 + 200, y1 + 265), "PADDING (Internal Space)", font=f_code, fill=(74, 222, 128))

        # Content
        draw.rounded_rectangle([x1 + 240, y1 + 310, x2 - 240, y2 - 230], radius=8, fill=(56, 189, 248, 80), outline=(56, 189, 248), width=2)
        draw.text((cx - 120, cy - 20), "CONTENT (Width x Height)", font=f_sub, fill=(255, 255, 255))

    elif diagram_type == "wireframe_mockup":
        draw.text((x1 + 60, y1 + 50), "Mobile Wireframe & Information Architecture", font=f_sub, fill=(56, 189, 248))
        # Phone Frame
        draw.rounded_rectangle([cx - 200, y1 + 120, cx + 200, y2 - 60], radius=24, fill=(15, 23, 42), outline=(148, 163, 184), width=3)
        # Notch / Camera
        draw.rounded_rectangle([cx - 50, y1 + 130, cx + 50, y1 + 145], radius=6, fill=(51, 65, 85))

        # App Header
        draw.rectangle([cx - 190, y1 + 160, cx + 190, y1 + 220], fill=(30, 41, 59))
        draw.text((cx - 160, y1 + 180), "Navigation Bar", font=f_code, fill=(203, 213, 225))

        # Hero Banner Wireframe
        draw.rectangle([cx - 180, y1 + 240, cx + 180, y1 + 380], fill=(51, 65, 85))
        draw.line([cx - 180, y1 + 240, cx + 180, y1 + 380], fill=(71, 85, 105), width=2)
        draw.line([cx - 180, y1 + 380, cx + 180, y1 + 240], fill=(71, 85, 105), width=2)
        draw.text((cx - 70, y1 + 300), "[ Image Hero ]", font=f_code, fill=(255, 255, 255))

        # Card 1 & Card 2 Wireframe
        draw.rounded_rectangle([cx - 180, y1 + 400, cx + 180, y1 + 480], radius=8, fill=(30, 41, 59))
        draw.rectangle([cx - 160, y1 + 420, cx + 160, y1 + 435], fill=(71, 85, 105))
        draw.rectangle([cx - 160, y1 + 445, cx + 80, y1 + 455], fill=(51, 65, 85))

        draw.rounded_rectangle([cx - 180, y1 + 500, cx + 180, y1 + 580], radius=8, fill=(30, 41, 59))
        draw.rectangle([cx - 160, y1 + 520, cx + 160, y1 + 535], fill=(71, 85, 105))
        draw.rectangle([cx - 160, y1 + 545, cx + 50, y1 + 555], fill=(51, 65, 85))

        # Bottom Tab Bar
        draw.rectangle([cx - 190, y2 - 130, cx + 190, y2 - 70], fill=(30, 41, 59))
        draw.text((cx - 150, y2 - 105), "🏠 Home   🔍 Explore   👤 Profile", font=f_code, fill=(148, 163, 184))

    elif diagram_type == "usability_matrix":
        draw.text((x1 + 60, y1 + 50), "Usability Evaluation Matrix", font=f_sub, fill=(56, 189, 248))
        # 4 Quadrants
        draw.rounded_rectangle([x1 + 60, y1 + 140, cx - 20, cy - 20], radius=12, fill=(30, 41, 59), outline=(99, 102, 241), width=2)
        draw.text((x1 + 80, y1 + 160), "1. Learnability", font=f_sub, fill=(255, 255, 255))
        draw.text((x1 + 80, y1 + 210), "Can first-time users accomplish", font=f_body, fill=(148, 163, 184))
        draw.text((x1 + 80, y1 + 245), "basic tasks without training?", font=f_body, fill=(148, 163, 184))

        draw.rounded_rectangle([cx + 20, y1 + 140, x2 - 60, cy - 20], radius=12, fill=(30, 41, 59), outline=(34, 197, 94), width=2)
        draw.text((cx + 40, y1 + 160), "2. Efficiency", font=f_sub, fill=(255, 255, 255))
        draw.text((cx + 40, y1 + 210), "Once users learn the design,", font=f_body, fill=(148, 163, 184))
        draw.text((cx + 40, y1 + 245), "how quickly can they execute?", font=f_body, fill=(148, 163, 184))

        draw.rounded_rectangle([x1 + 60, cy + 20, cx - 20, y2 - 60], radius=12, fill=(30, 41, 59), outline=(245, 158, 11), width=2)
        draw.text((x1 + 80, cy + 40), "3. Error Recovery", font=f_sub, fill=(255, 255, 255))
        draw.text((x1 + 80, cy + 90), "How many errors do users make?", font=f_body, fill=(148, 163, 184))
        draw.text((x1 + 80, cy + 125), "Can they easily recover?", font=f_body, fill=(148, 163, 184))

        draw.rounded_rectangle([cx + 20, cy + 20, x2 - 60, y2 - 60], radius=12, fill=(30, 41, 59), outline=(239, 68, 68), width=2)
        draw.text((cx + 40, cy + 40), "4. Satisfaction", font=f_sub, fill=(255, 255, 255))
        draw.text((cx + 40, cy + 90), "System Usability Scale (SUS)", font=f_body, fill=(148, 163, 184))
        draw.text((cx + 40, cy + 125), "Target SUS Score > 75 points", font=f_body, fill=(148, 163, 184))

    elif diagram_type == "python_memory":
        draw.text((x1 + 60, y1 + 50), "Python Memory & Object Reference Model", font=f_sub, fill=(56, 189, 248))
        # Stack vs Heap
        draw.rounded_rectangle([x1 + 60, y1 + 140, cx - 30, y2 - 60], radius=12, fill=(30, 41, 59), outline=(99, 102, 241), width=2)
        draw.text((x1 + 80, y1 + 170), "Call Stack (Variable Names)", font=f_sub, fill=(255, 255, 255))
        draw.rounded_rectangle([x1 + 80, y1 + 240, cx - 60, y1 + 320], radius=8, fill=(15, 23, 42))
        draw.text((x1 + 100, y1 + 265), "user_name  ----->", font=f_code, fill=(56, 189, 248))
        draw.rounded_rectangle([x1 + 80, y1 + 360, cx - 60, y1 + 440], radius=8, fill=(15, 23, 42))
        draw.text((x1 + 100, y1 + 385), "courses    ----->", font=f_code, fill=(245, 158, 11))

        draw.rounded_rectangle([cx + 30, y1 + 140, x2 - 60, y2 - 60], radius=12, fill=(30, 41, 59), outline=(34, 197, 94), width=2)
        draw.text((cx + 50, y1 + 170), "Private Heap (Objects in Memory)", font=f_sub, fill=(255, 255, 255))
        draw.rounded_rectangle([cx + 50, y1 + 240, x2 - 90, y1 + 320], radius=8, fill=(15, 23, 42))
        draw.text((cx + 70, y1 + 265), "str object: 'Hitha' (id: 0x7f..)", font=f_code, fill=(56, 189, 248))
        draw.rounded_rectangle([cx + 50, y1 + 360, x2 - 90, y1 + 440], radius=8, fill=(15, 23, 42))
        draw.text((cx + 70, y1 + 385), "list object: ['Web', 'Python']", font=f_code, fill=(245, 158, 11))

    elif diagram_type == "ui_vs_ux":
        draw.text((x1 + 60, y1 + 50), "Comparing UI Design vs UX Design", font=f_sub, fill=(56, 189, 248))
        # Left card: UI Design
        draw.rounded_rectangle([x1 + 40, y1 + 120, cx - 20, y2 - 40], radius=16, fill=(30, 41, 59), outline=(99, 102, 241), width=2)
        draw.text((x1 + 70, y1 + 150), "UI: User Interface", font=f_title, fill=(255, 255, 255))
        draw.text((x1 + 70, y1 + 210), "The Visual & Interactive Surface", font=f_sub, fill=(129, 140, 248))
        ui_points = [
            "• Visual Design & Aesthetic Polish",
            "• Typography & Color Palettes",
            "• Buttons, Icons & Input Fields",
            "• Micro-interactions & Transitions",
            "• Design Tokens & Component Libraries"
        ]
        py = y1 + 270
        for p in ui_points:
            draw.text((x1 + 70, py), p, font=f_body, fill=(226, 232, 240))
            py += 48
        draw.rounded_rectangle([x1 + 70, y2 - 120, cx - 50, y2 - 60], radius=8, fill=(99, 102, 241, 60))
        draw.text((x1 + 90, y2 - 100), "Focus: How the product LOOKS & FEELS", font=f_code, fill=(255, 255, 255))

        # Right card: UX Design
        draw.rounded_rectangle([cx + 20, y1 + 120, x2 - 40, y2 - 40], radius=16, fill=(30, 41, 59), outline=(34, 197, 94), width=2)
        draw.text((cx + 50, y1 + 150), "UX: User Experience", font=f_title, fill=(255, 255, 255))
        draw.text((cx + 50, y1 + 210), "The Journey & Architecture", font=f_sub, fill=(74, 222, 128))
        ux_points = [
            "• User Research & Empathy Mapping",
            "• Information Architecture (IA)",
            "• User Journey & Friction Elimination",
            "• Wireframing & Rapid Prototyping",
            "• Usability Auditing & Analytics"
        ]
        py = y1 + 270
        for p in ux_points:
            draw.text((cx + 50, py), p, font=f_body, fill=(226, 232, 240))
            py += 48
        draw.rounded_rectangle([cx + 50, y2 - 120, x2 - 70, y2 - 60], radius=8, fill=(34, 197, 94, 60))
        draw.text((cx + 70, y2 - 100), "Focus: How the product WORKS & FLOWS", font=f_code, fill=(255, 255, 255))

    elif diagram_type == "ucd_cycle":
        draw.text((x1 + 60, y1 + 50), "The 5-Stage User-Centered Design Process", font=f_sub, fill=(56, 189, 248))
        stages = [
            ("1. EMPATHIZE", "Research user needs & pain points", (99, 102, 241)),
            ("2. DEFINE", "State exact user problems & goals", (56, 189, 248)),
            ("3. IDEATE", "Explore multiple creative solutions", (245, 158, 11)),
            ("4. PROTOTYPE", "Build interactive mockups & flows", (168, 85, 247)),
            ("5. TEST", "Observe real users & iterate relentlessly", (34, 197, 94)),
        ]
        sy = y1 + 120
        for idx, (title, desc, color) in enumerate(stages):
            draw.rounded_rectangle([x1 + 60, sy, x2 - 60, sy + 88], radius=12, fill=(30, 41, 59), outline=color, width=2)
            draw.rounded_rectangle([x1 + 80, sy + 18, x1 + 250, sy + 70], radius=8, fill=color)
            draw.text((x1 + 95, sy + 30), title, font=get_font(FONT_BOLD_PATH, 20), fill=(255, 255, 255))
            draw.text((x1 + 280, sy + 30), desc, font=f_body, fill=(241, 245, 249))
            if idx < len(stages) - 1:
                draw.line([(x1 + x2) // 2, sy + 88, (x1 + x2) // 2, sy + 115], fill=(148, 163, 184), width=3)
            sy += 115

    elif diagram_type == "login_case_study":
        draw.text((x1 + 60, y1 + 50), "Practical Case Study: Accessible High-Conversion Login", font=f_sub, fill=(56, 189, 248))
        # Form Container
        draw.rounded_rectangle([cx - 240, y1 + 110, cx + 240, y2 - 40], radius=16, fill=(15, 23, 42), outline=(99, 102, 241), width=2)
        draw.text((cx - 190, y1 + 140), "Welcome Back to Vidora", font=f_title, fill=(255, 255, 255))
        draw.text((cx - 190, y1 + 195), "Sign in to access your course videos", font=f_body, fill=(148, 163, 184))

        # Email field
        draw.text((cx - 190, y1 + 245), "Email Address *", font=get_font(FONT_BOLD_PATH, 18), fill=(226, 232, 240))
        draw.rounded_rectangle([cx - 190, y1 + 275, cx + 190, y1 + 330], radius=8, fill=(30, 41, 59), outline=(56, 189, 248), width=1)
        draw.text((cx - 170, y1 + 292), "designer@vidora.edu", font=f_code, fill=(203, 213, 225))

        # Password field
        draw.text((cx - 190, y1 + 355), "Password *", font=get_font(FONT_BOLD_PATH, 18), fill=(226, 232, 240))
        draw.text((cx + 70, y1 + 355), "Forgot password?", font=f_body, fill=(56, 189, 248))
        draw.rounded_rectangle([cx - 190, y1 + 385, cx + 190, y1 + 440], radius=8, fill=(30, 41, 59), outline=(71, 85, 105), width=1)
        draw.text((cx - 170, y1 + 402), "••••••••••••", font=f_code, fill=(203, 213, 225))
        draw.text((cx + 120, y1 + 402), "👁 Show", font=f_body, fill=(148, 163, 184))

        # Primary CTA Button
        draw.rounded_rectangle([cx - 190, y1 + 470, cx + 190, y1 + 530], radius=8, fill=(99, 102, 241))
        draw.text((cx - 50, y1 + 488), "Sign In", font=get_font(FONT_BOLD_PATH, 22), fill=(255, 255, 255))

        # Divider
        draw.line([cx - 190, y1 + 560, cx - 30, y1 + 560], fill=(51, 65, 85), width=1)
        draw.text((cx - 15, y1 + 550), "or", font=f_body, fill=(148, 163, 184))
        draw.line([cx + 15, y1 + 560, cx + 190, y1 + 560], fill=(51, 65, 85), width=1)

        # Google OAuth button
        draw.rounded_rectangle([cx - 190, y1 + 585, cx + 190, y1 + 640], radius=8, fill=(30, 41, 59), outline=(71, 85, 105), width=1)
        draw.text((cx - 90, y1 + 602), "G  Continue with Google", font=f_body, fill=(241, 245, 249))

        # Accessibility Badge
        draw.rounded_rectangle([cx - 190, y1 + 665, cx + 190, y1 + 710], radius=6, fill=(34, 197, 94, 40))
        draw.text((cx - 165, y1 + 678), "✓ WCAG 2.1 AA Compliant: 4.8:1 Contrast", font=f_code, fill=(34, 197, 94))

    elif diagram_type == "dashboard_case_study":
        draw.text((x1 + 60, y1 + 50), "Practical Case Study: Modern Analytics Dashboard", font=f_sub, fill=(56, 189, 248))
        # Top Stats Cards
        card_w = 260
        gap = 20
        stats = [
            ("Active Students", "14,820", "+12.4% this wk", (34, 197, 94)),
            ("Completion Rate", "87.6%", "+3.2% vs avg", (56, 189, 248)),
            ("Avg Watch Time", "38.5m", "Top 5% engaged", (245, 158, 11)),
        ]
        sx = x1 + 40
        for title, val, badge, bcol in stats:
            draw.rounded_rectangle([sx, y1 + 110, sx + card_w, y1 + 240], radius=12, fill=(30, 41, 59), outline=(51, 65, 85), width=1)
            draw.text((sx + 20, y1 + 130), title, font=f_body, fill=(148, 163, 184))
            draw.text((sx + 20, y1 + 165), val, font=f_title, fill=(255, 255, 255))
            draw.text((sx + 20, y1 + 210), badge, font=f_code, fill=bcol)
            sx += card_w + gap

        # Chart Container Mockup
        draw.rounded_rectangle([x1 + 40, y1 + 265, x2 - 40, y2 - 40], radius=14, fill=(15, 23, 42), outline=(51, 65, 85), width=1)
        draw.text((x1 + 70, y1 + 290), "Daily Video Engagement & Playback Trends", font=f_sub, fill=(255, 255, 255))
        draw.text((x2 - 260, y1 + 295), "Last 30 Days ▼", font=f_code, fill=(56, 189, 248))

        # Chart Grid Lines
        for gy in [y1 + 360, y1 + 430, y1 + 500, y1 + 570]:
            draw.line([x1 + 80, gy, x2 - 80, gy], fill=(30, 41, 59), width=1)

        # Smooth Simulated Curve
        points = [
            (x1 + 90, y1 + 540),
            (x1 + 180, y1 + 510),
            (x1 + 280, y1 + 480),
            (x1 + 380, y1 + 490),
            (x1 + 480, y1 + 440),
            (x1 + 580, y1 + 410),
            (x1 + 680, y1 + 380),
            (x1 + 780, y1 + 350),
        ]
        for i in range(len(points) - 1):
            draw.line([points[i], points[i+1]], fill=(99, 102, 241), width=4)
            draw.ellipse([points[i][0] - 5, points[i][1] - 5, points[i][0] + 5, points[i][1] + 5], fill=(56, 189, 248))
        draw.ellipse([points[-1][0] - 6, points[-1][1] - 6, points[-1][0] + 6, points[-1][1] + 6], fill=(34, 197, 94))
        draw.text((x1 + 70, y2 - 80), "Clear typography, balanced data density, and contextual time filtering reduce cognitive fatigue.", font=f_code, fill=(148, 163, 184))

    elif diagram_type == "accessibility_checklist":
        draw.text((x1 + 60, y1 + 50), "Accessibility (a11y) & WCAG Guidelines", font=f_sub, fill=(56, 189, 248))
        a11y_items = [
            ("4.5:1 Contrast Ratio", "Ensures text remains legible for users with low vision or color blindness.", (34, 197, 94)),
            ("Keyboard Navigability", "Every interactive element must be reachable & operable via Tab and Enter keys.", (56, 189, 248)),
            ("Visible Focus Rings", "Clear 2px outline around focused controls so keyboard users never lose their place.", (245, 158, 11)),
            ("Descriptive Alt Text", "Images and icons convey meaningful functional context to screen readers.", (168, 85, 247)),
            ("Error Prevention & Labels", "Inputs use persistent labels, aria-describedby for errors, not just placeholders.", (239, 68, 68)),
        ]
        sy = y1 + 120
        for title, desc, color in a11y_items:
            draw.rounded_rectangle([x1 + 50, sy, x2 - 50, sy + 84], radius=10, fill=(30, 41, 59), outline=color, width=1)
            draw.text((x1 + 75, sy + 15), f"✓ {title}", font=get_font(FONT_BOLD_PATH, 20), fill=color)
            draw.text((x1 + 75, sy + 48), desc, font=f_body, fill=(226, 232, 240))
            sy += 105
