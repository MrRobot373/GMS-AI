/** When the server starts: open the database and pick up any course that was being written when the app last stopped. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { runner } = await import("./server/runner");
  runner();
}
