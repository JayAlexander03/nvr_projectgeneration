# Mineral ownership codes: review sheet

BLM's state offices describe mineral ownership in their own codes. This is how the
app reads each one. **It is a draft: please correct it.** Only "claimable" makes
private surface count as federal minerals with special rules, and only "claimable"
keeps BLM or Forest Service surface free of the "no claimable federal minerals
shown" flag. Acres are measured from the maps read on 25 December 2026 and include all
surface: BLM, Forest Service, parks, reservations, private.

The readings:

- **claimable**: federal minerals that include gold, silver, copper, rare earths and fluorite.
- **federal, not claimable**: only coal, oil, gas, phosphate, sodium, uranium and the like.
- **leased, not claimed**: acquired minerals, which the government bought or was given back.
- **not federal**, **tribal**.
- **undetermined**: BLM's code does not settle it. Treated as not claimable, never as open.

Arizona, California, Idaho and Nevada have no usable layer: "not mapped".

## Questions, by the acres that depend on them

1. **New Mexico `T`, "other minerals are owned by the U.S." (1,836,000 acres).** About
   930,000 acres are private surface, 338,000 Indian land, 256,000 BLM or Forest Service.
   BLM does not say which minerals. Read as undetermined. Do you know these from plats?
2. **Reconveyed land, given back to the government.** Since 20 August 1988 the law opens exchange
   land after 90 days unless something else closes it; older land needs an opening order.
   Utah `RECON` in three recent exchanges (510,000 acres) is read as claimable. The rest of Utah's
   (228,000 acres) and Montana's `Recon` (369,000 acres, nearly all Forest Service) are read as
   undetermined since 26 December 2026, because no opening order was found. Do you know of any?
3. **Colorado `Other` (615,000 acres: 264,000 private, 254,000 BLM or Forest Service).** Read as undetermined.
4. **Oregon and Washington `RST`, "restricted" (266,000 acres, 246,000 of them BLM, mostly
   in south-east Oregon).** BLM's data standard lists the word and does not explain it;
   on plats "restricted" means the government does not own the whole mineral estate.
   Read as undetermined, so this BLM ground gets the flag.
5. **Shares** ("50% Interest", `ALX`, "Coal, 50% all other minerals"; about 30,000 acres). Read as undetermined.
   Utah's acquired shares (12,500 acres) are read as acquired.
6. **Utah `QCD` (3,200 acres).** We take it for a quitclaim deed to the government. Read as undetermined.
7. **Utah: 228,000 acres on tribal surface are marked as all federal minerals** with patent
   number "Federal". Read as undetermined since 26 December 2026: the surface map excludes nearly all of it, but not every parcel.
8. **Uranium and thorium only** (about 72,000 acres, Wyoming). Read as not claimable, because
   none of our minerals is included.
9. **Montana rows the app does not read.** They show no claimable federal minerals, so BLM or
   Forest Service surface there gets the flag. Among them: undetermined (`UND`, about
   6 million acres, nearly none of it marked BLM) and acquired minerals marked `RST`,
   "restricted" (about 1 million acres). Should either be shown?

10. **Acquired land in Colorado, Wyoming and New Mexico.** These maps do not mark it. Minerals under
   land the government bought cannot be claimed, only leased (43 CFR 3503.13, 3811.2-9). It matters
   most on the national grasslands (Thunder Basin, Comanche, Pawnee, Kiowa: some 946,000 acres read as
   claimable, an unknown part of them bought). Should those read as undetermined?

To change a reading, change `class` in `land.mineral_code` and set `reviewed` to true.
The next sync applies it without reading the source again.

## Colorado

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `No Minerals` | as the code says | 37,034,313 | not federal |
| `All Minerals` | as the code says | 27,303,315 | claimable |
| `Coal Only` | as the code says | 1,331,855 | federal, not claimable |
| `Other` | BLM: part of the mineral estate, for example a future interest or a share. | 614,644 | undetermined |
| `Oil and Gas Only` | as the code says | 252,199 | federal, not claimable |
| `Oil, Gas and Coal Only` | as the code says | 78,179 | federal, not claimable |
| (blank) | No code given. | 9 | undetermined |

## New Mexico

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `A` | All minerals owned by the U.S. | 33,194,056 | claimable |
| `T` | 'Other minerals are owned by the U.S.' BLM does not say which. | 1,835,587 | undetermined |
| `C` | Only coal. | 265,369 | federal, not claimable |
| `O` | Only oil and gas. | 253,758 | federal, not claimable |
| `G` | Only oil, gas and coal. | 49,129 | federal, not claimable |

## Utah

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `ALL_MIN X` | All minerals federal. | 34,829,208 | claimable |
| `ALL_MIN I` | All minerals held for a tribe (I for Indian). | 2,096,030 | tribal |
| `ALL_MIN X / RECON` | Reconveyed in one of three exchanges of recent years (serials 77266, 79162, 87577). | 510,412 | claimable |
| `ALL_MIN X / TRIBAL SURFACE` | All minerals federal, but BLM marks the surface as tribal. | 227,540 | undetermined |
| `ALL_MIN X / RECON OLD` | Reconveyed outside those exchanges. | 227,516 | undetermined |
| `ALL_MIN X / WD` | Warranty deed. | 283 | leased, not claimed |
| `ALL_MIN X / BASE LANDS` | Land offered in an exchange. | 162 | undetermined |
| `ALL_MIN X / RECON PART` | Reconveyed, with a share such as 1/2. | 80 | undetermined |
| `LEASABLE X` | Only named minerals federal: oil, gas, coal, oil shale, potash, sodium, phosphate, geothermal or gilsonite. | 538,283 | federal, not claimable |
| `LEASABLE I` | Only named leasable minerals, held for a tribe. | 198,155 | tribal |
| `ALL_MIN X / ACQ` | All minerals federal, patent or serial number says ACQ. | 92,174 | leased, not claimed |
| (blank) | No mineral marked. | 75,958 | undetermined |
| `UNKNOWN` | BLM marks the minerals as unknown. | 57,953 | undetermined |
| `ALL_MIN X / ACQ PART` | As ACQ, with a share such as 1/2. | 12,543 | leased, not claimed |
| `ALL_MIN X / TRIBAL` | All minerals marked federal, but the patent number says Tribal. | 5,329 | tribal |
| `ALL_MIN X / QCD` | All minerals federal, patent number says QCD, a quitclaim deed. Which way the deed went is not shown. | 3,183 | undetermined |
| `ALL_MIN X / UNKNOWN` | Marked both as all minerals and as unknown. | 1,511 | undetermined |

## Wyoming

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `All` | as the code says | 38,560,215 | claimable |
| `None` | as the code says | 19,931,492 | not federal |
| `Indian-All` | as the code says | 1,739,897 | tribal |
| `Coal` | as the code says | 1,697,276 | federal, not claimable |
| `Oil,Gas` | as the code says | 322,292 | federal, not claimable |
| `Leasable` | as the code says | 63,865 | federal, not claimable |
| `Oil,Gas,Coal` | as the code says | 63,255 | federal, not claimable |
| `Indian-Oil,Gas` | as the code says | 50,644 | tribal |
| `Fissionable Materials` | Fissionable materials: uranium and thorium, not one of our minerals. | 42,980 | federal, not claimable |
| `Phosphate` | as the code says | 31,008 | federal, not claimable |
| `Oil,Gas,Fis Mat` | Fissionable materials: uranium and thorium, not one of our minerals. | 23,875 | federal, not claimable |
| `Other` | BLM does not say which. | 17,789 | undetermined |
| `50% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 8,979 | undetermined |
| `All Except Sand & Gravel` | The exception is not one of our minerals. | 7,522 | claimable |
| `Oil,Gas,Coal,Potass,Sod` | as the code says | 3,463 | federal, not claimable |
| `Coal,Sand & Gravel` | as the code says | 3,438 | federal, not claimable |
| `Indian-Other` | as the code says | 3,396 | tribal |
| `Locatable` | as the code says | 3,293 | claimable |
| `Oil,Gas,Coal,Fis Mat` | Fissionable materials: uranium and thorium, not one of our minerals. | 3,219 | federal, not claimable |
| `Coal,Fis Mat` | Fissionable materials: uranium and thorium, not one of our minerals. | 2,062 | federal, not claimable |
| `All Except Oil,Gas` | The exception is not one of our minerals. | 2,025 | claimable |
| `Oil,Gas,Coal Royalty Int` | as the code says | 1,830 | federal, not claimable |
| `All Except Bentonite` | The exception is not one of our minerals. | 1,550 | claimable |
| `Oil,Gas,Coal,Sod,Potash` | as the code says | 1,495 | federal, not claimable |
| `Oil,Gas,Potass,Sod` | as the code says | 1,328 | federal, not claimable |
| `Oil,Gas,Sodium` | as the code says | 1,141 | federal, not claimable |
| `All Except Coal` | The exception is not one of our minerals. | 818 | claimable |
| `Coal, 50% all other minerals` | The government owns a share. Whether a claim can be made on a share is not settled here. | 724 | undetermined |
| `Oil,Gas,Oil Shale` | as the code says | 712 | federal, not claimable |
| `97.5% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 677 | undetermined |
| `Oil,Gas,Sod` | as the code says | 613 | federal, not claimable |
| `Oil,Gas,Phos` | as the code says | 543 | federal, not claimable |
| `Oil,Gas,Coal,Phos` | as the code says | 505 | federal, not claimable |
| `All Except Oil,Gas,Coal` | The exception is not one of our minerals. | 485 | claimable |
| `Oil,Gas,Coal,Oil Shale` | as the code says | 439 | federal, not claimable |
| `Indian-Phosphate` | as the code says | 400 | tribal |
| `Oil,Gas,Potass,Sod,Phos` | as the code says | 361 | federal, not claimable |
| `Oil,Gas,Oil Shale,Nitrogen` | as the code says | 359 | federal, not claimable |
| `83.33% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 338 | undetermined |
| `47.5% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 335 | undetermined |
| `25% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 321 | undetermined |
| `Indian-Coal` | as the code says | 244 | tribal |
| `All Except Oil` | The exception is not one of our minerals. | 162 | claimable |
| `Sodium` | as the code says | 156 | federal, not claimable |
| `Oil,Gas,Geothermal` | as the code says | 149 | federal, not claimable |
| `Geothermal` | as the code says | 127 | federal, not claimable |
| `All Except Leasable` | The exception is not one of our minerals. | 80 | claimable |
| `Indian-75% Interest` | as the code says | 80 | tribal |
| `Oil,Gas,Phosphate` | as the code says | 62 | federal, not claimable |
| `92.31% Interest (12/13ths)` | The government owns a share. Whether a claim can be made on a share is not settled here. | 59 | undetermined |
| `Indian-Oil,Gas,Phos` | as the code says | 51 | tribal |
| `Oil,Gas,Coal,Sod` | as the code says | 47 | federal, not claimable |
| `93.75% Interest` | The government owns a share. Whether a claim can be made on a share is not settled here. | 40 | undetermined |
| `Phos,Fis Mat` | Fissionable materials: uranium and thorium, not one of our minerals. | 40 | federal, not claimable |
| `Sodium,Potash` | as the code says | 20 | federal, not claimable |
| `Oil,Gas,Petroleum` | as the code says | 5 | federal, not claimable |
| (blank) | No code given. | under 1 | undetermined |

## Montana (only rows with federal hardrock minerals are read)

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `PD ALL` | Public domain. All minerals. | 30,295,658 | claimable |
| `PD ... / RECON` | Public domain, and the comment says Recon: land given back. | 369,081 | undetermined |
| `PD ... / TITLE` | The comment says the title is uncertain or still to be researched. | 3,205 | undetermined |
| `PD ... / PART` | The comment names a share, such as 50%. | 481 | undetermined |
| `PD ... / ACQ RST` | The acquired half is restricted. | 240 | undetermined |
| `ACQ ALL` | Acquired. All minerals. | 237,858 | leased, not claimed |
| `ACQ XOG` | Acquired. All minerals except oil and gas. | 9,501 | leased, not claimed |
| `PD XOG` | Public domain. All minerals except oil and gas. | 488 | claimable |
| `ACQ XCO` | Acquired. All minerals except coal. | 2,478 | leased, not claimed |
| `ACQ HRD` | Acquired. Hard rock (locatable) minerals. | 2,055 | leased, not claimed |
| `PD ALL + ACQ ALL` | All minerals in both columns: public domain and acquired. | 585 | undetermined |
| `PD XCO` | Public domain. All minerals except coal. | 50 | claimable |
| `PD HRD` | Public domain. Hard rock (locatable) minerals. | 107 | claimable |
| `PD XSG` | Public domain. All minerals except sand and gravel. | 80 | claimable |
| `ACQ ACQ` | Acquired minerals (all). | 80 | leased, not claimed |
| `PD ALL + ACQ HRD` | Hardrock minerals in both columns: public domain and acquired. | 7 | undetermined |

Listed by BLM or prepared for, not on the map today: `PD XGE` (claimable), `PD XGG` (claimable), `ACQ XGE` (leased, not claimed), `ACQ XGG` (leased, not claimed), `ACQ XSG` (leased, not claimed), `PD ACQ` (leased, not claimed).

## Oregon and Washington

| Code | What BLM calls it, or our note | Acres | Read as |
| --- | --- | ---: | --- |
| `NON` | None. | 50,130,585 | not federal |
| `ALL` | All minerals. | 44,911,679 | claimable |
| `UND` | Undetermined. | 7,884,612 | undetermined |
| `ACQ` | Acquired minerals, all. | 1,353,008 | leased, not claimed |
| `WATER` | Water. | 341,367 | not federal |
| `RST` | Restricted: probably the government does not own the whole mineral estate. | 266,175 | undetermined |
| `O&G` | Oil and gas. | 73,797 | federal, not claimable |
| `OTH` | Other. BLM does not say which. | 37,739 | undetermined |
| `OGE` | Oil, gas and geothermal. | 35,639 | federal, not claimable |
| `COL` | Coal. | 30,647 | federal, not claimable |
| `GEO` | Geothermal. | 30,483 | federal, not claimable |
| `HRD` | Hard rock (locatable) minerals. | 21,820 | claimable |
| `ATM` | All minerals held in trust. | 21,085 | tribal |
| `XOG` | All minerals except oil and gas. | 18,807 | claimable |
| `ALX` | All minerals except some fractional portion. The government owns a share. Whether a claim can be made on a share is not settled here. | 17,835 | undetermined |
| `OIL` | Oil. | 3,420 | federal, not claimable |
| `OSP` | Oil, gas, geothermal, sodium and potassium. | 3,393 | federal, not claimable |
| `XGE` | All minerals except geothermal. | 2,436 | claimable |
| `S&G` | Sand and gravel. | 2,044 | federal, not claimable |
| `COG` | Coal, oil and gas. | 1,538 | federal, not claimable |
| `XGG` | All minerals except oil, gas and geothermal. | 1,189 | claimable |
| `GES` | Geothermal, sand and gravel. | 206 | federal, not claimable |
| `GAS` | Gas. | 160 | federal, not claimable |
| `SOP` | Sodium and potassium. | 120 | federal, not claimable |

Listed by BLM or prepared for, not on the map today: `XSG` (claimable), `GEU` (undetermined), `GET` (federal, not claimable), `POT` (federal, not claimable), `SOD` (federal, not claimable), `THR` (federal, not claimable), `URA` (federal, not claimable), `URT` (federal, not claimable).
