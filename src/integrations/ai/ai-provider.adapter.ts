import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface AiCompletionInput {
  systemPrompt: string;
  userPrompt: string;
  groundedFacts: Record<string, unknown>;
}

export interface AiCompletionOutput {
  content: string;
  provider: string;
  model: string;
  tokenUsage?: Record<string, unknown>;
}

@Injectable()
export class AiProviderAdapter {
  constructor(private readonly configService: ConfigService) {}

  async generateResponse(input: AiCompletionInput): Promise<AiCompletionOutput> {
    const provider = (this.configService.get<string>('aiProvider') ?? '').trim().toLowerCase();
    const apiKey = (this.configService.get<string>('aiApiKey') ?? '').trim();
    const model = (this.configService.get<string>('aiModel') ?? '').trim() || 'gpt-4o-mini';

    if (provider === 'ollama') {
      const baseUrl = (process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434').replace(/\/$/, '');
      const ollamaModel = (this.configService.get<string>('aiModel') ?? '').trim() || 'llama3.2';
      try {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: ollamaModel,
            stream: false,
            messages: [
              { role: 'system', content: input.systemPrompt },
              {
                role: 'user',
                content: `Question: ${input.userPrompt}\n\nAuthorized Database Context (JSON):\n${JSON.stringify(input.groundedFacts)}`,
              },
            ],
          }),
        });
        if (response.ok) {
          const data = (await response.json()) as {
            message?: { content?: string };
          };
          const text = data.message?.content?.trim();
          if (text) {
            return {
              content: text,
              provider: 'ollama',
              model: ollamaModel,
            };
          }
        }
      } catch {
        // Fall through to grounded local engine if local Ollama daemon is not running
      }
    }

    if (provider === 'openai' && apiKey) {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [
            { role: 'system', content: input.systemPrompt },
            {
              role: 'user',
              content: `Question: ${input.userPrompt}\n\nAuthorized Database Context (JSON):\n${JSON.stringify(input.groundedFacts)}`,
            },
          ],
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: Record<string, unknown>;
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          return {
            content: text,
            provider: 'openai',
            model,
            tokenUsage: data.usage,
          };
        }
      }
    }

    // Grounded deterministic summary when external AI provider credentials are not configured
    return {
      content: this.buildGroundedSummary(input.userPrompt, input.groundedFacts),
      provider: 'grounded-local-engine',
      model: 'deterministic-v1',
    };
  }

  private buildGroundedSummary(
    prompt: string,
    facts: Record<string, unknown>,
  ): string {
    const entries = Object.entries(facts);
    if (entries.length === 0) {
      return 'No authorized business records matched your query, or your account lacks permission for the requested modules.';
    }

    const lines: string[] = [
      `Grounded ERP summary for query: "${prompt}"`,
    ];
    for (const [toolName, payload] of entries) {
      lines.push(`- ${toolName}: ${JSON.stringify(payload)}`);
    }
    return lines.join('\n');
  }
}
