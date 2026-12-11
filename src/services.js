const nodemailer = require('nodemailer');
const axios = require('axios');

async function email(to, subject, text) {
  if (!process.env.MAIL_USER || !process.env.MAIL_PASS) return { skipped: true };
  const t = nodemailer.createTransport({
    host: process.env.MAIL_HOST || 'smtp.gmail.com',
    port: Number(process.env.MAIL_PORT || 465),
    secure: String(process.env.MAIL_SECURE || 'true') === 'true',
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_PASS }
  });
  return t.sendMail({
    from: process.env.MAIL_FROM || process.env.MAIL_USER,
    to, subject, text
  });
}

const DEFAULT_SYSTEM =
  'You are AVENQORI AI Tutor. Explain clearly, adapt to learner level, and avoid fabricating facts.';

async function ai(prompt, system = DEFAULT_SYSTEM) {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    return {
      answer: 'AI provider is not configured. Add AI_API_KEY in Backend/.env to enable generated answers.',
      configured: false
    };
  }

  const provider = String(process.env.AI_PROVIDER || '').toLowerCase();
  const model = process.env.AI_MODEL || (provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini');

  // Gemini's native generateContent API uses the API key as x-goog-api-key.
  // This avoids sending a Gemini key as an OpenAI Bearer token.
  if (provider === 'gemini' || model.toLowerCase().startsWith('gemini')) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await axios.post(url, {
      systemInstruction: {
        parts: [{ text: String(system || DEFAULT_SYSTEM) }]
      },
      contents: [{
        role: 'user',
        parts: [{ text: String(prompt || '') }]
      }],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048
      }
    }, {
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim()
      },
      timeout: 45000
    });

    const answer = (response.data?.candidates?.[0]?.content?.parts || [])
      .map(part => part.text || '')
      .join('')
      .trim();

    if (!answer) {
      const reason = response.data?.promptFeedback?.blockReason;
      throw new Error(reason
        ? `Gemini did not return an answer (blocked: ${reason}).`
        : 'Gemini returned an empty response.');
    }
    return { answer, configured: true, provider: 'gemini', model };
  }

  // Keep support for OpenAI-compatible providers.
  const rawBaseUrl = process.env.AI_BASE_URL || 'https://api.openai.com/v1';
  const baseUrl = rawBaseUrl.endsWith('/') ? rawBaseUrl.slice(0, -1) : rawBaseUrl;
  const response = await axios.post(`${baseUrl}/chat/completions`, {
    model,
    messages: [
      { role: 'system', content: String(system || DEFAULT_SYSTEM) },
      { role: 'user', content: String(prompt || '') }
    ]
  }, {
    headers: { Authorization: `Bearer ${apiKey.trim()}` },
    timeout: 45000
  });
  return {
    answer: response.data?.choices?.[0]?.message?.content || '',
    configured: true,
    provider: 'openai-compatible',
    model
  };
}

module.exports = { email, ai };
