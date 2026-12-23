---
id: g2mgqg7sby
tags:
  - idea
---

# Tactile sensing as language

## The hunch

Was thinking about the soft gripper data last week - 40 minutes isn't much but we've got fairly clean force and position streams. And I keep coming back to this: why not treat tactile readings the way we treat text? Tokenise the sensor stream, build a vocabulary of tactile "words", feed it into a sequence model. The analogy is loose but interesting. Text is discrete symbols in time. Tactile is continuous but contains structure - peaks and plateaus, transitions between states. You can imagine quantising or clustering those patterns.

The appeal is obvious: LLMs have learned something real about sequences. Maybe there's something about how a gripper *feels* contact, applies force, releases - a temporal grammar to manipulation that we could capture if we'd just discretise it right. And once you have tokens, you get to use all the machinery: attention, next-token prediction, maybe even in-context learning for new objects.

Priya said it sounds like I'm trying to make tactile data do something it isn't, which is fair. But I can't shake the feeling there's something there.

## Tokenisation options

The hard part: what's the vocabulary? A few ways to think about it.

**Clustering in state space.** Take windows of tactile data - say 50 ms - compute features (mean force, variance, maybe a rough direction), cluster with k-means. Each cluster is a token. Pros: straightforward, gives you a fixed vocab size. Cons: you're throwing away temporal structure within the window, and the cluster boundaries are arbitrary. Does token 42 really mean something different from token 41?

**Learned quantization.** Train a small VQ-VAE on short tactile clips, learn a codebook end-to-end. Better in theory - the model learns what distinctions matter. But now you're training an extra component and it's a black box what the tokens mean.

**Manually defined events.** Maybe the tokens aren't statistical clusters but *events*: "contact", "slip detected", "force rising", "transition to full grasp". You'd need to hand-engineer features and thresholds, which feels brittle. But it's interpretable and doesn't require a lot of data.

**Adaptive tokenisation.** What if the vocabulary changes per object or per phase of manipulation? 几十个 tokens for the initial approach, different ones for the grasp phase. Probably overcomplicating it.

I think I'd start with VQ-VAE. It's learnable but not too exotic, and at least you can look at what the codes are capturing.

## Related work to check

- The Gato paper did some version of this across modalities, I think? Converting everything to tokens and then predicting. Need to reread.
- There's definitely work on quantising continuous sensor streams for RL, but usually for efficiency, not for language models.
- [[Tactile sensing and world models]] - I haven't written this yet but it's the obvious connection. If tactile tokens go into a sequence model, where does that model live? Are we building a world model that predicts future tactile tokens? And how does that feed back into [[Tactile in the world model]]?
- Might be worth looking at speech models too - they tokenise audio waveforms and use them in language models. Different modality but similar problem.

## Why it might be nonsense

The honest list.

**Tactile is high-bandwidth and structured in a way text isn't.** Text is sparse - most positions are spaces or punctuation. Tactile is dense. You could have rapid force transients, and binning them into 50 ms windows loses information. Text also has a grammar from language; tactile data just has the physics of contact.

**Your vocabulary might not be meaningful.** If you're clustering, you get clusters. That's not the same as tokens that capture something real about manipulation. You could have two grips that feel similar to your tokeniser but are actually quite different - different friction, different object compliance.

**Sequence prediction might be the wrong target.** Given a sequence of tactile tokens, predicting the next one is not the same as learning to manipulate. See [[Imitation vs prediction]] - I've been thinking about this. Prediction is useful but it's not control. A model that can predict tactile sequences perfectly might not know how to *cause* useful ones.

**You have 40 minutes of data.** That's not enough to train a real tokeniser + sequence model end-to-end. You'd need to be very careful about validation, or you're just overfitting.

Still, none of these are fatal. Just... you'd have to be careful.

## Small first test

Simplest thing: extract the force magnitude from the gripper over one successful grasp trial. Chunk it into 20 ms windows, compute mean and std. Run k-means with $k = 8$. Do it by hand, look at what you get. Are the clusters interpretable? Do they correspond to phases - approach, contact, squeeze, hold, release?

Then: fit a bigram model. How predictable are these tokens? If you see token 3 (high force), what comes next? If it's random, you've learned nothing.

```python
# pseudocode
force_chunks = [force[i:i+20] for i in range(0, len(force), 20)]
features = [(np.mean(f), np.std(f)) for f in force_chunks]
kmeans = KMeans(n_clusters=8)
tokens = kmeans.fit_predict(features)
# plot tokens over time, visualise clusters
```

If that's boring - just noise - abandon it. But if you see structure, if the tokens correlate with what you know about the grasp, then maybe there's something to tokenise. And then you'd know whether to bother with the VQ-VAE.
