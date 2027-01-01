# Rich fixture ⟦H01⟧

⟦P01⟧ Plain paragraph with **bold**, _italic_, `inline code`, a [link](https://example.org) and a citation [@smith2020; @doe2021, p. 12].

⟦P02⟧ Footnote reference here[^n1] and a reference link [ref text][r1] in the middle.

## Lists ⟦H02⟧

- ⟦L01⟧ first item
- ⟦L02⟧ second item
  - ⟦L03⟧ nested item
    1. ⟦L04⟧ ordered deep
- [ ] ⟦L05⟧ task open
- [x] ⟦L06⟧ task done

1. ⟦L07⟧ one
2. ⟦L08⟧ two

## Table ⟦H03⟧

| Col A      |      Col B       | Col C |
| :--------- | :--------------: | ----: |
| ⟦T01⟧ a1   |        b1        |   1.0 |
| ⟦T02⟧ a2   |      **b2**      |   2.5 |
| ⟦T03⟧ שלום | mixed עברית text |     3 |

## Code ⟦H04⟧

```python
def square(x):  # C01
    return x ** 2
```

## Math ⟦H05⟧

⟦P03⟧ Inline math $E = mc^2$ and $\alpha_i^2 + \beta$ in a sentence.

$$
\int_0^1 x^2\,dx = \frac{1}{3}
$$

⟦P04⟧ After the display equation.

## עברית ⟦H06⟧

⟦P05⟧ זוהי פסקה בעברית עם מילה English באמצע ומספר 123 בסוף.

⟦P06⟧ Mixed: English sentence עם עברית בפנים, and back to English.

> ⟦Q01⟧ ציטוט בעברית עם **הדגשה**.

⟦P07⟧ Emoji 🧪🔬 and astral 𝔸𝔹 characters.

⟦END⟧ Final paragraph of the body.

[^n1]: First footnote text F01.

[r1]: https://example.com/reference
