# The machine the local model has to run on

The numbers below come from a photograph of the machine's own Windows system screen, relayed by the user's assistant on
2026-12-10. They replace the 8 GB assumption the local default was sized against.

## The machine

| | |
|---|---|
| Model | HP ProDesk 400 G7 |
| CPU | Intel Core i5-10500, 3.10 GHz, 6 cores |
| RAM | 12.0 GB (11.8 GB usable) |
| Graphics | Intel UHD 630, integrated. No discrete GPU |
| Disks | 932 GB HDD and 119 GB SSD; 210 GB used in total |
| OS | Windows, 64-bit |
| Management | Domain-joined; reports itself as monitored by Windows Security |

## What that changes

**RAM is not the constraint it was assumed to be.** The default rule (`pickDefaultModel` in
`packages/tool-runtime/local-model-status.js`) starts on `qwen2.5-coder:7b` at 8 GB and above. The large model held
5.07 GB resident while loaded on an 8 GB two-core Windows runner, so on 12 GB it fits with room to spare. Memory is not
the reason to pick the small model on this machine.

**There is no GPU, so every token is a CPU token.** The 7B model at four-bit quantisation is roughly 4.7 GB of weights
plus a context cache; both are read and computed on the i5's six cores and share the 12 GB with Windows, the browser and
the IDE. The light 3B model is roughly 2 GB. Nothing in the product requires a GPU, and nothing here is being sized for
one: GPU-dependent routes are out for this machine.

**The small SSD is the awkward part.** 119 GB holds the system, and 210 GB is already used across both disks. Ollama's
own Windows documentation asks for at least 4 GB for the binary install and says models run to tens of gigabytes, so
leaving the model cache on `C:` is the wrong default here. The cache is placed deliberately:

- binary install: home directory by default, or `OllamaSetup.exe /DIR="d:\some\location"`
- model cache: the per-user environment variable `OLLAMA_MODELS` pointing at a folder on the 932 GB HDD
  (Settings, environment variables, edit variables for your account), then quit and relaunch the tray application
- budget: about 5 GB for the 7B model and 2 GB for the 3B, so roughly 7 GB if both are kept

Source: <https://docs.ollama.com/windows>.

## Can this be done without administrator rights

The vendor's own page says the install does not require Administrator and installs in the home directory by default,
and that `OLLAMA_MODELS` is set per user account rather than machine-wide. So the technical route needs no elevation.

Two things on this machine could still stop it, and neither is something the product can decide:

1. A domain-joined PC usually carries software-restriction policy. A per-user install that needs no administrator rights
   can still be blocked by policy that only lets allow-listed programs run.
2. The vendor's stated requirement is Windows 10 22H2 or newer. The system screen the numbers came from does not say
   which Windows build it is.

So the plain answer is: it should install without admin rights, and that is unverified on this machine until someone
tries it there. Nothing has been installed, and no install is planned until the user says whether he is allowed to.

## What is measured, and what is not

Measured, on this repository's Linux test box and on an 8 GB two-core Windows runner:

- the 7B model held 5.07 GB resident while loaded and answered nine questions with no error (Windows runner)
- the light model's Arabic was measurably weaker in the same three questions: foreign letters inside an Arabic sentence,
  and repeated words

Not measured anywhere:

- tokens per second on the i5-10500 with no GPU. There is no GPU on the test box and no local runtime installed on it,
  so there is no honest number to quote yet. The product does not promise one either: the local-model note says the
  first answer takes longer than the ones after it, and gives no duration, because the duration it used to give had
  never been measured on a machine without a graphics card.
- first-token latency, resident size of the 3B model, and behaviour under 12 GB with a browser open.

When the machine is available and the user allows an install, the measurement is: pull the 7B model, ask the same nine
questions, record tokens per second and peak resident size, and only then decide whether 7B stays the default there or
the 3B becomes it. Until that run exists, the default stays as it is and this page says so.

## What the note on screen says

`navigator.deviceMemory` is capped at 8 by the browser spec, so the page cannot see 12 GB: it reads 8. The note used to
print "This computer has 8 GB", which would be a wrong statement about this machine. It now prints "8 GB or more" at the
cap and an exact figure below it. Test: "the note explains the default on this machine, in both directions".
