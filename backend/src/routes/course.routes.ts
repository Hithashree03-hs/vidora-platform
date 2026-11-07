
import { Router } from "express";
import {
  enrollInCourse,
  getCourseLearning,
  getMyCourses,
  listCourses,
  streamLessonVideo,
  updateLessonProgress,
} from "../controllers/course.controller.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/", listCourses);
router.get("/stream/:token", streamLessonVideo);
router.get("/enrolled", requireAuth, getMyCourses);
router.post("/:courseId/enroll", requireAuth, enrollInCourse);
router.get("/:courseId/learning", requireAuth, getCourseLearning);
router.put("/lessons/:lessonId/progress", requireAuth, updateLessonProgress);

export default router;
