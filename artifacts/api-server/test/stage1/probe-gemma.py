"""Stage 1 step 1: live availability probe of the two Gemma 4 :free models on OpenRouter.

Two requests per model: (a) Arabic + forced tool call, (b) image input. The key is never read
here: the session proxy injects it; the Authorization header below holds a placeholder only.
Run: python3 -I test/stage1/probe-gemma.py <image.png> <out.json>
"""
import base64, json, sys, time, urllib.request

MODELS = ["google/gemma-4-31b-it:free", "google/gemma-4-26b-a4b-it:free"]
URL = "https://openrouter.ai/api/v1/chat/completions"
TOOL = {"type": "function", "function": {"name": "search_listings", "description": "Search the marketplace for listings.",
        "parameters": {"type": "object", "properties": {"item": {"type": "string"}, "maxPrice": {"type": "number"}, "currency": {"type": "string"}},
                       "required": ["item"]}}}


def call(body):
    request = urllib.request.Request(URL, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer proxy-injected"})
    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            payload = json.loads(response.read())
            status = response.status
    except urllib.error.HTTPError as error:
        payload, status = {"error": error.read().decode()[:600]}, error.code
    except Exception as error:  # timeouts, resets
        payload, status = {"error": type(error).__name__ + ": " + str(error)[:300]}, None
    latency = round((time.time() - started) * 1000)
    choice = (payload.get("choices") or [{}])[0]
    message = choice.get("message") or {}
    return {"status": status, "latencyMs": latency, "returnedModel": payload.get("model"), "provider": payload.get("provider"),
            "finishReason": choice.get("finish_reason"), "usage": payload.get("usage"), "content": (message.get("content") or "")[:800],
            "toolCalls": [{"name": c["function"]["name"], "arguments": c["function"]["arguments"]} for c in message.get("tool_calls") or []],
            "error": payload.get("error")}


image = base64.b64encode(open(sys.argv[1], "rb").read()).decode()
results = []
for model in MODELS:
    results.append({"model": model, "probe": "arabic+tool", **call({
        "model": model, "max_tokens": 400, "temperature": 0.2, "tools": [TOOL], "tool_choice": "auto",
        "messages": [{"role": "system", "content": "أنت جاسم، مساعد سوق عربي. استخدم الأداة عندما يطلب المستخدم البحث."},
                     {"role": "user", "content": "بدي أدور على لابتوب مستعمل بأقل من 300 دينار أردني"}]})})
    results.append({"model": model, "probe": "image", **call({
        "model": model, "max_tokens": 300, "temperature": 0.2,
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": "ما هذا المنتج؟ صِف لونه وشكله بجملة عربية واحدة، ولا تخمّن علامة تجارية غير ظاهرة."},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64," + image}}]}]})})
    print(json.dumps({k: results[-2][k] for k in ("model", "status", "latencyMs", "returnedModel", "provider", "toolCalls")}, ensure_ascii=False))
    print(json.dumps({k: results[-1][k] for k in ("model", "status", "latencyMs", "returnedModel", "provider", "content")}, ensure_ascii=False))
json.dump({"ranAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "results": results}, open(sys.argv[2], "w"), ensure_ascii=False, indent=2)
