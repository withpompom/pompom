# cluster etiquette

After the thing with Tom last month (queuing three full training runs during everyone else's deadline week, tying up half the GPUs), we need actual rules. Dr Okafor agreed. This is what we're doing.

## Quotas

We have 8 GPUs total in the partition. Our group's hard cap. Full stop.

- [x] Check current usage before submitting: `sinfo -p gpu_partition` then `squeue -p gpu_partition`
- [x] If you're at or near 8, queue it for later. Seriously.
- [ ] Never submit a job thinking "it'll only run for an hour so it's fine", it won't

See [[GPU quota]] for the actual breakdown. Tom gets 4 during his normal runs but needs to queue sweeps overnight if we're busy. That's the deal.

| Job type | Max concurrent | Notes |
|----------|----------------|-------|
| Interactive dev | 1 GPU | Per person, 2hr max |
| Training run | 2-3 GPUs | Depends on batch size, talk first if unsure |
| Hyperparameter sweep | Queue overnight | Use [[slurm array jobs]] with throttle |
| Validation/eval | CPU only | Unless you have a real reason |

If your job is preempted (and it will be sometimes), you need to handle checkpoints. See [[slurm preemption]] for the SIGUSR1 setup.

For Wei and visitors: ask me or Priya before your first submission. It takes 5 minutes and saves everyone grief.

## Interactive sessions

Don't leave them running. I mean it.

- [x] `sinteractive -p gpu_partition --gres=gpu:1 -t 120` for actual interactive work (testing code, debugging)
- [x] Kill it when you're done. `exit` or `scancel <jobid>`
- [ ] Do NOT queue training jobs then pretend you're "testing" to keep a GPU allocated
- [x] If you need longer than 2 hours, submit a proper batch job

The cluster monitoring thing Marta set up will flag jobs idle for >30min. It's not personal, it's just waste. If you're waiting for something, do other work.

> [!warning]
> Interactive sessions that "accidentally" run 8 hours overnight will result in me asking you to explain to Dr Okafor. This happened twice already. Don't be that person.

If you're doing actual interactive work (code testing, small experiments), fine. But if you're just avoiding batch submission because you're lazy, use a batch job. It's faster anyway once you learn the template.

## Scratch space

`/scratch` fills up. It always does.

- [x] Check your usage: `du -sh ~/scratch/*` monthly
- [x] Delete old checkpoints and intermediate outputs after the paper/report is done
- [ ] Don't assume "I'll clean it up later", you won't
- [x] Log files that are >100MB per run? Compress or delete them

Before you leave for the summer or after a big experiment finishes, spend 20 minutes cleaning. It takes nothing and it means Marta doesn't have to send the "please delete your data" email to everyone.

If your job crashes and generates 50GB of garbage, you own cleaning that up. Don't just leave it.

Backups: `/scratch` is not backed up. Use it for checkpoints and temp data only. Real results live on `/home` or external drives. #code/tools

## Who to ask

- **Submission questions**: Priya or me first. She knows the array job patterns better than anyone.
- **GPU access/quota**: Talk to me if you think you need an exception. You probably don't, but ask anyway.
- **Cluster issues, monitoring, quotas**: Marta. She's the actual sysadmin and very patient. But don't ask her to clean your scratch because you forgot it existed.
- **SLURM weirdness**: Check the log files first (`cat slurm-<jobid>.out`), then ask. Most failures are obvious once you look.
- **Preemption and checkpointing**: See [[slurm preemption]]. If you're losing work, you didn't set it up right.

**Before you email anyone:** 
- Run `squeue` and `sinfo` yourself
- Check your own job output files
- Google the error (seriously, 80% of SLURM questions have StackOverflow answers)

If something is genuinely broken (queue down, nodes crashed, permission error), tell Marta immediately. But "my job didn't run" is usually "I submitted it at 3am and didn't check the status page."

Dr Okafor will review this in lab meeting next week. Feedback welcome. But this is what we're doing starting Monday.
