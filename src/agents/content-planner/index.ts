import {
  AgentExecutor,
  DefaultRequestHandler,
  ExecutionEventBus,
  InMemoryTaskStore,
  RequestContext,
  TaskStore,
} from '@a2a-js/sdk/server';
import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { ai } from './genkin.js';

import {
  AgentCard,
  Message,
  Task,
  TaskStatusUpdateEvent,
  TextPart,
} from '@a2a-js/sdk';
import { A2AExpressApp } from '@a2a-js/sdk/server/express';

import * as dotenv from 'dotenv';
import { MessageData, z } from 'genkit';
dotenv.config();

if (!process.env.GOOGLE_API_KEY) {
  console.error('GOOGLE_API_KEY environment variable is not set.');
  throw new Error('GOOGLE_API_KEY environment variable is not set.');
}

const planningPrompt = ai.definePrompt({
  name: 'contentPlanning',
  input: {
    schema: z.object({
      topic: z.string(),
    }),
  },
  prompt: `
You are a professional content strategist and planner.

Your job is to create a detailed **content plan** based on the provided topic or idea.
Include:
- A clear outline (headings and subtopics)
- Suggested tone and target audience
- Suggested keywords or SEO angle
- Recommended length and format (e.g., blog, post, article)
- Optional call-to-action or summary idea

Respond in clear and well-structured Hindi.
Your response must ONLY contain the final content plan — no explanations.
`,
});

class ContentPlannerExecutorAgent implements AgentExecutor {
  private cancelledTasks = new Set<string>();

  execute = async (
    requestContext: RequestContext,
    eventBus: ExecutionEventBus
  ): Promise<void> => {
    const userMessage = requestContext.userMessage;
    const existingTask = requestContext.task;

    const taskId = existingTask?.id || uuidv4();
    const contextId =
      userMessage.contextId || existingTask?.contextId || uuidv4();

    console.log(
      `[ContentPlannerAgentExecutor] Processing message ${userMessage.messageId} for task ${taskId} (context: ${contextId})`
    );

    if (!taskId) {
      const initialTask: Task = {
        kind: 'task',
        id: taskId,
        contextId: contextId,
        status: {
          state: 'submitted',
          timestamp: new Date().toISOString(),
        },
        history: [userMessage],
        metadata: userMessage.metadata,
      };
      eventBus.publish(initialTask);
    }

    // Notify that planning started
    const workingStatusUpdate: TaskStatusUpdateEvent = {
      kind: 'status-update',
      taskId: taskId,
      contextId: contextId,
      status: {
        state: 'working',
        message: {
          kind: 'message',
          role: 'agent',
          messageId: uuidv4(),
          parts: [{ kind: 'text', text: 'Content planning in progress...' }],
          taskId: taskId,
          contextId: contextId,
        },
        timestamp: new Date().toISOString(),
      },
      final: false,
    };
    eventBus.publish(workingStatusUpdate);

    // Prepare message history
    const history = existingTask?.history ? [...existingTask.history] : [];
    if (!history.find((m) => m.messageId === userMessage.messageId)) {
      history.push(userMessage);
    }

    const historyValidMessages: MessageData[] = history
      .map((m) => ({
        role: (m.role === 'agent' ? 'model' : 'user') as 'user' | 'model',
        content: m.parts
          .filter((p: TextPart) => p.kind === 'text' && !!p.text)
          .map((p: TextPart) => ({ text: p.text })),
      }))
      .filter((m) => !!m.content.length);

    if (historyValidMessages.length === 0) {
      console.warn(
        `[ContentPlannerAgentExecutor] No valid text messages found for task ${taskId}.`
      );
      const failureUpdate: TaskStatusUpdateEvent = {
        kind: 'status-update',
        taskId: taskId,
        contextId: contextId,
        status: {
          state: 'failed',
          message: {
            kind: 'message',
            role: 'agent',
            messageId: uuidv4(),
            parts: [{ kind: 'text', text: 'No message found to process.' }],
            taskId: taskId,
            contextId: contextId,
          },
          timestamp: new Date().toISOString(),
        },
        final: true,
      };
      eventBus.publish(failureUpdate);
      return;
    }

    // Call LLM
    try {
      const response = await planningPrompt(
        {},
        {
          messages: historyValidMessages,
        }
      );

      if (this.cancelledTasks.has(taskId)) {
        console.log(
          `[ContentPlannerAgentExecutor] Request cancelled for task: ${taskId}`
        );
        const cancelledUpdate: TaskStatusUpdateEvent = {
          kind: 'status-update',
          taskId: taskId,
          contextId: contextId,
          status: {
            state: 'canceled',
            timestamp: new Date().toISOString(),
          },
          final: true,
        };
        eventBus.publish(cancelledUpdate);
        return;
      }

      const responseText = response.text;
      console.info(
        `[ContentPlannerAgentExecutor] Generated Plan: ${responseText}`
      );

      const agentMessage: Message = {
        kind: 'message',
        role: 'agent',
        messageId: uuidv4(),
        parts: [{ kind: 'text', text: responseText || 'Planning completed.' }],
        taskId: taskId,
        contextId: contextId,
      };

      const finalUpdate: TaskStatusUpdateEvent = {
        kind: 'status-update',
        taskId: taskId,
        contextId: contextId,
        status: {
          state: 'completed',
          message: agentMessage,
          timestamp: new Date().toISOString(),
        },
        final: true,
      };
      eventBus.publish(finalUpdate);

      console.log(
        `[ContentPlannerAgentExecutor] Task ${taskId} finished with state: completed`
      );
    } catch (error) {
      console.error(
        `[ContentPlannerAgentExecutor] Error processing task ${taskId}:`,
        error
      );
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error occurred';
      const errorUpdate: TaskStatusUpdateEvent = {
        kind: 'status-update',
        taskId: taskId,
        contextId: contextId,
        status: {
          state: 'failed',
          message: {
            kind: 'message',
            role: 'agent',
            messageId: uuidv4(),
            parts: [{ kind: 'text', text: `Agent error: ${errorMessage}` }],
            taskId: taskId,
            contextId: contextId,
          },
          timestamp: new Date().toISOString(),
        },
        final: true,
      };
      eventBus.publish(errorUpdate);
    }
  };

  cancelTask = async (taskId: string): Promise<void> => {
    this.cancelledTasks.add(taskId);
  };
}

const contentPlannerAgentCard: AgentCard = {
  name: 'Content Planner Agent',
  description: 'An agent that creates detailed content outlines and plans.',
  url: 'http://localhost:3002',
  version: '1.0.0',
  capabilities: {
    streaming: true,
    pushNotifications: false,
    stateTransitionHistory: false,
  },
  security: undefined,
  defaultInputModes: ['text'],
  defaultOutputModes: ['text'],
  protocolVersion: '0.3.0',
  skills: [
    {
      id: 'planner',
      name: 'Plan content',
      description:
        'Generates outline, tone, keywords, and structure for content.',
      tags: ['planner', 'strategy', 'seo'],
      examples: [
        'Plan an article about sustainable travel in India.',
        'Create a YouTube video content plan for personal finance tips.',
      ],
      inputModes: ['text'],
      outputModes: ['text'],
    },
  ],
};

async function main() {
  const taskStore: TaskStore = new InMemoryTaskStore();
  const agentExecutor: AgentExecutor = new ContentPlannerExecutorAgent();
  const requestHandler = new DefaultRequestHandler(
    contentPlannerAgentCard,
    taskStore,
    agentExecutor
  );

  const appBuilder = new A2AExpressApp(requestHandler);
  const app = appBuilder.setupRoutes(express());

  const PORT = process.env.CONTENT_PLANNER_AGENT_PORT || 3002;

  app.listen(PORT, () => {
    console.log(
      `[ContentPlannerAgent] Agent Card: http://localhost:${PORT}/.well-known/agent-card.json`
    );
  });
}

main().catch(console.error);
