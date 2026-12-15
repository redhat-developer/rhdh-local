Using the following MKdocs extensions can enhance your TechDocs, making the user experience richer and more appealing for the reader. These samples were developed based on the reference documentation [here](https://squidfunk.github.io/mkdocs-material/reference/). View the source code of this page to discover the correct markup to use for each item displayed below.

## Quotes

!!! quote "This is a quote"
    You don't have to add a title to a quote, they're optional.

## Callouts (Admonitions)

There are lots of types to choose from. You don't have to add a title to an admonition, they're optional. See [here](https://squidfunk.github.io/mkdocs-material/reference/admonitions/).

!!! info "This is an Info Card"
    There are lots of types to choose from. See [here](https://squidfunk.github.io/mkdocs-material/reference/admonitions/).

!!! warning "This is a Warning Card"
    This callout contains a warning.

!!! note "This is a Note Card"
    This callout contains a note.

???+ question "This Question Can Be Contracted"
    This is expanded by default (but can be contracted).

??? tip "This Tip is Contracted (By Default)"
    This is contracted by default (but can be expanded).

## Content Tabs

Particularly useful for code blocks for different programming languages or platforms, but could have many other users.

=== "Mac OS & Linux"

    ```bash
    # Extract the tar archive into your ~/downloads directory
    tar -xvf my-bundle.tar -C ./downloads
    ```

=== "Windows"

    ```powershell
    # Extract the zip
    Expand-Archive .\my-bundle.zip
    ```

=== "Text"

    You can have what you like in here, just like an admonition. It doesn't *have* to be code blocks 😄.

## Buttons

[Subscribe to our newsletter](#){ .md-button }

!!! note "More diagrams and examples"
    You can find much more information about PlantUML and samples to try on their [website](https://plantuml.com/). Use the links at the top of the page for samples.

## Footnotes

TechDocs lets you keep documentation alongside your source code[^1], so it stays current as the project evolves.[^2]

[^1]: This "docs as code" approach means your documentation goes through the same review process as your code.

[^2]:
    When documentation lives in the same repository as the code it describes, pull requests can update both at once. Reviewers can verify that the documentation matches the implementation before the change merges.

## Text Formatting

Text can be {--deleted--} and replacement text {++added++}. This can also be combined into {~~one~>a single~~} operation. {==Highlighting==} is also
possible {>>and comments can be added inline<<}.

{==

Formatting can also be applied to blocks by putting the opening and closing
tags on separate lines and adding new lines between the tags and the content.

==}

- ==This was marked==
- ^^This was inserted^^
- ~~This was deleted~~

- Subtext H~2~O
- Supertext A^T^A

## Task Lists

Automatic rendering of Markdown task lists.

- [x] Phase 1
- [x] Phase 2
- [ ] Phase 3

## Emoji

😄 You can use emojis in your writing! Copy them from [Emojipedia](https://emojipedia.org/) and paste directly into your Markdown ❤️.

## Images

You can align and resize images.

=== "Image LEFT"

    ![RHDH homepage showing the welcome dashboard](../images/homepage.png){ align=left }

=== "Image RIGHT"

    ![RHDH homepage showing the welcome dashboard](../images/homepage.png){ align=right }

=== "Image RESIZE"

    ![RHDH homepage showing the welcome dashboard](../images/homepage.png){ align=right width="200" }

You can add captions to your images.

<figure markdown>
  ![The Software Catalog in Red Hat Developer Hub](../images/software-catalog.png){ width="300" }
  <figcaption>The Software Catalog filtered to show registered systems.</figcaption>
</figure>

## Special Lists

Below is a "definition list." Notice the indentation...

`TechDocs`

:   A "docs as code" documentation system built into Red Hat Developer Hub.
    Write your content in Markdown and it appears alongside your components
    in the Software Catalog.

`MkDocs`

:   The static site generator that powers TechDocs. It converts your Markdown
    files into a browsable documentation site with navigation, search, and
    rich formatting.

    TechDocs uses the Material for MkDocs theme, which provides the
    admonitions, tabs, and other features shown on this page.

Below is a task list, with done and not done items...

- [x] Write a docs/index.md landing page for the component
- [ ] Add architecture diagrams to the design section
- [ ] Document the deployment and rollback procedures


## MDX truly sane lists

- `attributes`

- `customer`
  - `first_name`
    - `test`
  - `family_name`
  - `email`
- `person`
  - `first_name`
  - `family_name`
  - `birth_date`
- `subscription_id`

- `request`

## Tool tips

Links can have tool tips.

[Link with tool tip](https://example.com "I'm a tooltip!")

Link with tooltip (using the separate 'reference' syntax).

[Hover me][example]

[example]: https://example.com "I'm a tooltip!"


## Download Links

!!! note "Example Download Link"
    Download links can be created using the `{: download }` attribute. The syntax is:
    
    ```markdown
    [Link Text](../images/homepage.png){: download }
    ```
    
    Note: The file must exist in your repository for the download to work.


## Abbreviations & Acronyms

Define an abbreviation once and wherever it appears on the page it will be underlined. Hover over the underlined abbreviation and the expanded abbreviation is shown as a tool tip. No more wondering what "CNCF" stands for!

*[CNCF]: Cloud Native Computing Foundation