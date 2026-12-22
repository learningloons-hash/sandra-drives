export function speakableToolError(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    isError: true as const,
  };
}

export function toSpeakableToolError(err: unknown, shortContext: string): string {
  const raw = err instanceof Error ? err.message : String(err);

  if (raw.includes("GOOGLE_ROUTES_API_KEY is not set")) {
    return "Driving time is unavailable. Google Routes API key is not set.";
  }
  if (raw.includes("LTA_DATAMALL_ACCOUNT_KEY is not set")) {
    return "Live LTA data is unavailable. LTA DataMall key is not set.";
  }
  if (raw.includes("Google Routes API error")) {
    return "Could not get driving time. The Google Routes service returned an error.";
  }
  if (raw.includes("No driving route found")) {
    return "No driving route found between those places.";
  }
  if (raw.includes("LTA DataMall")) {
    return "Could not load LTA traffic data. Try again in a minute.";
  }

  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (trimmed.length <= 120) {
    return `${shortContext} failed. ${trimmed}`;
  }
  return `${shortContext} failed. Please try again.`;
}