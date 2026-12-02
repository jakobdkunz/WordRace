# wordrace

a semantic word-navigation game inspired by [semantle](https://semantle.com/) and the [wikipedia game](https://www.thewikigame.com/). start at one word, aim for the target word, and move by choosing from nearby words generated from GloVe embeddings.

play now at [wordrace.jakobkunz.com](https://wordrace.jakobkunz.com)!

## run locally

```sh
python3 -m http.server 8766 --directory public
```

then open `http://localhost:8766/`.

## acknowledgements

wordrace uses word graph is built from GloVe word vectors, English dictionary data from Kaikki.org/Wiktextract, the google 10000 english word lists, and english word-frequency scores from the `wordfreq` python package.
