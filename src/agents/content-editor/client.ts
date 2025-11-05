import { A2AClient } from '@a2a-js/sdk/client';
import { v4 as uuidv4 } from 'uuid';

const randomNonProfessionalText = `
Dear team, I just wanted to remind that the report was due yesterday, but I understand few of you were stuck in deployment issue.
Please make sure to share the updated files by EOD today, so we can close this task finally.
`;

async function main() {
  const client = await A2AClient.fromCardUrl(
    'http://localhost:3001/.well-known/agent-card.json'
  );
  console.log('Sending message...');
  const stream = client.sendMessageStream({
    message: {
      kind: 'message',
      messageId: uuidv4(),
      role: 'user',
      parts: [{ kind: 'text', text: randomNonProfessionalText }],
    },
    configuration: { blocking: true },
  });

  for await (const event of stream) {
    console.log(`kind of event: ` + event.kind + `\n`);
  }

  console.log('Completed');
}

main().catch((err) => {
  console.error('Unhandled error in main:', err);
  process.exit(1);
});
