/** The answer of `look`, or false when it is falsy, fails or outlasts `ms`. Never rejects. */
export function lookWithin(look, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
    Promise.resolve().then(look).then((answer) => resolve(answer || false), () => resolve(false)).finally(() => clearTimeout(timer));
  });
}
