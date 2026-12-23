# Gripper state in action vector

MSE loss drowns out gripper binary (open/close) when training with continuous arm movements - the loss just averages it away. Need to either weight it separately, use binary cross-entropy for that dim, or handle it as classification. Check [[ACT action chunking]] - they chunk actions but still need to think about this for gripper. #research/robot-learning

Tom keeps forgetting this and the soft gripper learns nothing. Make it a lab note.
