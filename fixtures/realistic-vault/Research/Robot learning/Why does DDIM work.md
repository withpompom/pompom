# Why does DDIM work

The key insight: DDIM uses a deterministic, non-Markovian reverse process that still optimises the same training objective as standard diffusion (via [[Score matching in one page]]). You don't need stochasticity to reverse the forward diffusion, just need the score. So [[DDIM]] works by taking bigger steps along the score, trading off sample quality for speed. Still trained end-to-end on the same denoising objective. #research/robot-learning
