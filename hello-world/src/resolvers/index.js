import Resolver from '@forge/resolver';
import { probeTeamworkGraph } from '../probe';

const resolver = new Resolver();

resolver.define('getText', () => 'Hello, world!');

resolver.define('probeGraph', (req) => probeTeamworkGraph(req.context.accountId));

export const handler = resolver.getDefinitions();
