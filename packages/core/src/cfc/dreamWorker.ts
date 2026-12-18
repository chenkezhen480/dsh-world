import { parentPort, workerData } from 'node:worker_threads';
import { fitDream, type DreamTrainRequest } from './dreamTrainer.ts';

if (!parentPort) throw new Error('CfC dream worker requires a parent port');
parentPort.postMessage(fitDream(workerData as DreamTrainRequest));
