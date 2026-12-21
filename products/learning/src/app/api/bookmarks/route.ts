import { getDb } from "@/server/db";
import { route } from "@/server/http";

/** Every lesson you bookmarked, newest first. */
export const GET = route(() =>
  getDb()
    .prepare(
      `select s.course_id as courseId, c.title as courseTitle, s.ordinal, l.title, s.bookmarked_at as bookmarkedAt
       from lesson_state s join course c on c.id = s.course_id join lesson l on l.course_id = s.course_id and l.ordinal = s.ordinal and l.current = 1
       where s.bookmarked_at is not null order by s.bookmarked_at desc`,
    )
    .all(),
);
