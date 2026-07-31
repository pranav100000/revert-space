import { analyzeScene } from "@/lib/analyze";

export async function POST(request: Request) {
  try {
    const { beforeBase64, afterBase64, mediaType } = await request.json();
    if (!beforeBase64 || !afterBase64) {
      return Response.json(
        { error: "Both beforeBase64 and afterBase64 are required." },
        { status: 400 },
      );
    }
    const diff = await analyzeScene(beforeBase64, afterBase64, mediaType);
    return Response.json(diff);
  } catch (err) {
    console.error("POST /api/diff failed:", err);
    return Response.json({ error: "Could not analyze the scene." }, { status: 500 });
  }
}
