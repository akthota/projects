import { Router } from 'express';
import {
  deployCaseDefinition,
  createCaseInstance,
  getCaseInstance,
  transitionTask,
  getCaseHistory,
} from '../api/caseController';

const router = Router();

router.post('/deploy', deployCaseDefinition);
router.post('/instance', createCaseInstance);
router.get('/instance/:id', getCaseInstance);
router.post('/tasks/:planItemId/transition', transitionTask);
router.get('/instance/:id/history', getCaseHistory);

export default router;
