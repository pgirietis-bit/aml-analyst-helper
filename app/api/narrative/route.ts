import { defaultNarrativeDeps, handleNarrativeRequest } from "@/lib/narrative/handler";
import { getUser } from "@/lib/supabase/require-user";

// A draft can take a while; the OpenRouter call itself times out after 90 s.
export const maxDuration = 120;

/** POST the masked case (the browser's SafeToSend body) and get an AI narrative draft with citation warnings. */
export async function POST(request: Request) {
  return handleNarrativeRequest(
    request,
    defaultNarrativeDeps(async () => (await getUser())?.id ?? null),
  );
}
