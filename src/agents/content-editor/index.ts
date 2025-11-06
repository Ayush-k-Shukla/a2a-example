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

const mainPrompt = ai.definePrompt({
  name: 'contentEditing',
  input: {
    schema: z.object({
      text: z.string(),
    }),
  },
  prompt: `
        You are an expert editor that can proof-read and polish content.

        Your output should only consist of the final polished content.
        Only respond with the correct polished content which can be copy pasted.
        Only respond with one correct option, No need to show all options.
        Do not explain any changes made.

        respond in hindi
`,
});

class ContentEditorExecuterAgent implements AgentExecutor {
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
      `[ContentEditorAgentExecutor] Processing message ${userMessage.messageId} for task ${taskId} (context: ${contextId})`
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
        history: [userMessage], // message published here will be available in task history
        metadata: userMessage.metadata,
      };
      eventBus.publish(initialTask);
    }

    // Publish work started event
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
          parts: [{ kind: 'text', text: 'Content Editing in progress...' }],
          taskId: taskId,
          contextId: contextId,
        },
        timestamp: new Date().toISOString(),
      },
      final: false,
    };
    eventBus.publish(workingStatusUpdate);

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

    // If no message fail
    if (historyValidMessages.length === 0) {
      console.warn(
        `[ContentEditorAgentExecutor] No valid text messages found in history for task ${taskId}.`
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

    // Call llm
    try {
      const response = await mainPrompt(
        {},
        {
          messages: historyValidMessages,
        }
      );

      // If cancelled stop
      if (this.cancelledTasks.has(taskId)) {
        console.log(
          `[ContentEditorAgentExecutor] Request cancelled for task: ${taskId}`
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
        `[ContentEditorAgentExecutor] Prompt response: ${responseText}`
      );

      const agentMessage: Message = {
        kind: 'message',
        role: 'agent',
        messageId: uuidv4(),
        parts: [{ kind: 'text', text: responseText || 'Completed.' }],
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
        final: true, // Complete execution
      };
      eventBus.publish(finalUpdate);

      console.log(
        `[ContentEditorAgentExecutor] Task ${taskId} finished with state: completed`
      );
    } catch (error) {
      console.error(
        `[ContentEditorAgentExecutor] Error processing task ${taskId}:`,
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

  cancelTask = async (
    taskId: string,
    eventBus: ExecutionEventBus
  ): Promise<void> => {
    this.cancelledTasks.add(taskId);
  };
}

const contentEditorAgentcard: AgentCard = {
  name: 'Content Editor Agent',
  description: 'An agent that can proof-read and polish the content.',
  url: 'http://localhost:3001',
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
      id: 'editor',
      name: 'Edit content',
      description: '',
      tags: ['writer', 'editor'],
      examples: [
        'Edit the following article, make sure it has a professional tone',
      ],
      inputModes: ['text'],
      outputModes: ['text'],
    },
  ],
};

async function main() {
  const taskStore: TaskStore = new InMemoryTaskStore();
  const agentExecuter: AgentExecutor = new ContentEditorExecuterAgent();
  const requestHandler = new DefaultRequestHandler(
    contentEditorAgentcard,
    taskStore,
    agentExecuter
  );

  const appBuilder = new A2AExpressApp(requestHandler);
  const app = appBuilder.setupRoutes(express());

  const PORT = process.env.CONTENT_EDITOR_AGENT_PORT || 3001;

  app.listen(PORT, () => {
    console.log(
      `[ContentEditorAgent] Agent Card: http://localhost:${PORT}/.well-known/agent-card.json`
    );
  });
}

main().catch(console.error);
