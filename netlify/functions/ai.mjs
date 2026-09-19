const headers = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export default async (request) => {
  // Для CORS
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers,
    });
  }

  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "Use POST request" }),
      {
        status: 405,
        headers,
      }
    );
  }

  try {
    const body = await request.json();

    const messages = body.messages || [
      {
        role: "user",
        content: body.message || "",
      },
    ];

    if (!messages.length) {
      return new Response(
        JSON.stringify({ error: "Message is required" }),
        {
          status: 400,
          headers,
        }
      );
    }

    const ollamaResponse = await fetch(
      "https://ollama.com/api/chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.OLLAMA_API_KEY}`,
        },
        body: JSON.stringify({
          model: process.env.OLLAMA_MODEL,
          messages,
          stream: false,
        }),
      }
    );

    const data = await ollamaResponse.json();

    if (!ollamaResponse.ok) {
      return new Response(
        JSON.stringify({
          error: "Ollama API error",
          details: data,
        }),
        {
          status: ollamaResponse.status,
          headers,
        }
      );
    }

    return new Response(
      JSON.stringify({
        message: data.message?.content || "",
        raw: data,
      }),
      {
        status: 200,
        headers,
      }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: error.message,
      }),
      {
        status: 500,
        headers,
      }
    );
  }
};