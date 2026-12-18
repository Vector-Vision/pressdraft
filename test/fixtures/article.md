This sample covers **every construct** the converter supports. It is written for *beginners* and experts alike.
A second line joins the paragraph,  
and two trailing spaces break it.

<!-- This comment must not reach WordPress. -->

## Prerequisites

- **Access:** an account on the weather station
- **Shell** 7.x and the module `Example.Weather.Tools`
  (a continuation line of the item)
- A nested list:
  - the first nested item
  - the second one with a [link](https://docs.example.invalid/stations/?a=1&b=2)
- Numbered steps inside:
  1. one
  2. two

## Initial state

![List of stations in the "admin" console](images/01-before.webp "Fig. 1 – Initial state")

## Procedure

### Step 1: Connect

First we connect with `Connect-Station`:

```powershell
# Connect to the station
$stationUrl = "https://station.example.invalid"
Connect-Station -Url $stationUrl
```

> [!TIP]
> Signing in with a key (`-KeyId`) suits automation.

> A sample quote – only real quotes get quotation marks from the theme.

### Step 2: List the readings

1. Run the command.
2. Check the output – the characters <, > and & must show correctly.

| Parameter | What it does | Example |
|---|---|---|
| `-Limit` | number of readings | `All` |
| `-Filter` | filter on the server | `Name -like "*north*"` |
| `-Join` | separator, such as \| | **bold** \| plain |

> [!WARNING]
> Listing all readings can take several minutes.

![The readings](images/02-after.webp "Fig. 2 – The result of `Get-Reading`")

> [!NOTE]
> We leave out the `TEST#0` station; it is a simulator.
>
> Second paragraph of the note.

#### Czech characters

Příliš žluťoučký kůň úpěl ďábelské ódy – *šikmo*, **tučně** a „uvozovky“.

---

## Containers

:::tabs
::tab Windows & macOS
Run **the installer**.

![The "animated" demo](images/03-demo.webp)

::tab Linux „shell“
| a | b |
|---|---|
| 1 | 2 |
:::

:::accordion
::item Does it cost *anything*?
No.

::item What ends a container?
A line with three colons, unless it is in a code block:

```text
:::
```
:::

:::details More about `readings`
### Units

- degrees
- percent
:::

## The whole script

The parameter `-StationUrl` is mandatory.

```powershell
<#
.SYNOPSIS
    Lists the readings of a station (a sample script for the conversion test).
.EXAMPLE
    ./Get-SampleReading.ps1 -StationUrl "https://station.example.invalid"
#>
param(
    [Parameter(Mandatory)][string]$StationUrl
)

Connect-Station -Url $StationUrl

# Readings with a name & value – the converter must escape <, > and &
Get-Reading -Limit All | Where-Object { $_.Station -ne "TEST#0" } |
    Select-Object Name, Value
```

## Sources

- [Readings – documentation](https://docs.example.invalid/readings)
