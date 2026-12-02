# wordrace

A semantic word-navigation game inspired by [Semantle](https://semantle.com/) and the [Wikipedia Game](https://www.thewikigame.com/). Start at one word, aim for the target word, and move by choosing from nearby words generated from GloVe embeddings.

## Run locally

```sh
python3 -m http.server 8766 --directory public
```

Then open `http://localhost:8766/`.

## Acknowledgements

Semantipedia's word graph is built from GloVe word vectors, English dictionary data from Kaikki.org/Wiktextract, the Google 10000 English word lists, and English word-frequency scores from the `wordfreq` Python package.
