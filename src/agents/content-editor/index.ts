import {
  AgentExecutor,
  ExecutionEventBus,
  RequestContext,
} from '@a2a-js/sdk/server';
import { ai } from './genkin.js';

import { AgentCard } from '@a2a-js/sdk';
import * as dotenv from 'dotenv';
dotenv.config();

if (!process.env.GOOGLE_API_KEY) {
  console.error('GOOGLE_API_KEY environment variable is not set.');
  throw new Error('GOOGLE_API_KEY environment variable is not set.');
}

const mainPrompt = ai.prompt('content_editor');

class ContentEditorExecuterAgent implements AgentExecutor {
  private cancelledTasks = new Set<string>();

  execute = async (
    requestContext: RequestContext,
    eventBus: ExecutionEventBus
  ): Promise<void> => {};

  cancelTask = async (
    taskId: string,
    eventBus: ExecutionEventBus
  ): Promise<void> => {
    this.cancelledTasks.add(taskId);
  };
}

const contentEditorAgentcard: AgentCard = {};
