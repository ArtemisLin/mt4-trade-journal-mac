#property strict
#property copyright "Gu Yu"
#property version   "1.05"
#property description "Read-only local trade journal bridge for MT4 Trade Journal."
#property description "Exports account snapshots to MQL4/Files/MT4JournalBridge."

input int HistoryLookbackDays = 30;
input bool ExportReviewH1 = true;

const int TIMER_SECONDS = 2;
const uint HEARTBEAT_MILLISECONDS = 15000;
const uint OFFSET_FRESH_MILLISECONDS = 15000;
const string EXPORT_DIRECTORY = "MT4JournalBridge";

string g_account_key = "";
string g_source_id = "";
string g_terminal_id = "";
string g_last_state = "";
uint g_last_write_tick = 0;
bool g_has_written = false;
bool g_invalid_number = false;
bool g_unknown_order_type = false;
datetime g_observed_server_time = 0;
uint g_server_advance_tick = 0;
bool g_has_server_advance = false;
uint g_last_issue_tick = 0;
bool g_has_logged_issue = false;

struct ReviewTrade
{
   long ticket;
   datetime time;
   string symbol;
   datetime opened;
};

datetime g_review_from = 0;
string g_review_done = "|";
int g_review_next = 0;
long retry_ticket[];
int retry_count[];
struct PeriodObservation
{
   long ticket;
   datetime opened;
   string account;
   int period;
};
PeriodObservation observations[];



// Deterministic, non-cryptographic identifier over UTF-16 code units.
// The account key is server + "|" + decimal login. Do not use this as encryption.
string StableId(const string value)
{
   uint first = 2166136261;
   uint second = 0x9e3779b9;
   for(int i = 0; i < StringLen(value); i++)
   {
      uint code = (uint)StringGetCharacter(value, i);
      first = (uint)((first ^ code) * (uint)16777619);
      second = (uint)((second ^ code) * (uint)2246822519);
   }
   return StringFormat("%08X%08X", first, second);
}

// Escape non-ASCII UTF-16 units too: the resulting JSON is ASCII and UTF-8 safe.
// Paired surrogate escapes are retained for characters outside the BMP.
string JsonString(const string value)
{
   string result = "\"";
   for(int i = 0; i < StringLen(value); i++)
   {
      ushort code = StringGetCharacter(value, i);
      if(code == 34)
         result += "\\\"";
      else if(code == 92)
         result += "\\\\";
      else if(code < 32 || code >= 127)
         result += StringFormat("\\u%04X", (uint)code);
      else
         result += StringSubstr(value, i, 1);
   }
   return result + "\"";
}

string JsonInteger(const long value)
{
   return IntegerToString(value);
}

string JsonNumber(const double value, const int digits)
{
   if(!MathIsValidNumber(value))
   {
      // This placeholder is NEVER published: the entire scan is rejected below.
      g_invalid_number = true;
      return "0";
   }
   return DoubleToString(value, digits);
}

string JsonBool(const bool value)
{
   return value ? "true" : "false";
}

string AccountTypeName(const long mode)
{
   if(mode == ACCOUNT_TRADE_MODE_DEMO) return "demo";
   if(mode == ACCOUNT_TRADE_MODE_REAL) return "live";
   if(mode == ACCOUNT_TRADE_MODE_CONTEST) return "contest";
   return "unknown";
}

string OrderTypeName(const int type)
{
   switch(type)
   {
      case OP_BUY: return "buy";
      case OP_SELL: return "sell";
      case OP_BUYLIMIT: return "buy_limit";
      case OP_SELLLIMIT: return "sell_limit";
      case OP_BUYSTOP: return "buy_stop";
      case OP_SELLSTOP: return "sell_stop";
      // MT4 history also contains broker balance and credit operations.
      case 6: return "balance";
      case 7: return "credit";
   }
   g_unknown_order_type = true;
   return "unknown";
}

void LogIssue(const string reason, const int error_code = 0)
{
   uint now_tick = GetTickCount();
   if(g_has_logged_issue && (uint)(now_tick - g_last_issue_tick) < 15000)
      return;
   // Log no login, company, comments, prices, order identifiers or credentials.
   Print("MT4JournalBridge: ", reason, " (error ", error_code, ").");
   g_has_logged_issue = true;
   g_last_issue_tick = now_tick;
}

void ResetAccount(const string account_key)
{
   g_account_key = account_key;
   g_source_id = StableId(account_key);
   g_last_state = "";
   g_last_write_tick = 0;
   g_has_written = false;
   g_observed_server_time = 0;
   g_server_advance_tick = 0;
   g_has_server_advance = false;
   g_review_from = 0;
   g_review_done = "|";
   g_review_next = 0;
   ArrayResize(retry_ticket,0);
   ArrayResize(retry_count,0);
   ArrayResize(observations,0);
   // Previous account files are intentionally retained for the journal reader.
}

// Remember only what could actually be observed in a new, active position.
// One tiny file per new fill survives timeframe changes, terminal restarts
// and Obsidian being closed. A zero denotes an unsupported or unrelated chart.
int ObservedPeriod(const bool active, const datetime now, const bool fresh)
{
   if(OrderType()!=OP_BUY && OrderType()!=OP_SELL) return 0;
   long ticket = (long)OrderTicket();
   datetime opened = OrderOpenTime();
   if(opened <= 0 || g_review_from <= 0 || opened < g_review_from) return 0;
   int count = ArraySize(observations);
   for(int i = count-1; i >= 0; i--)
      if(observations[i].ticket == ticket && observations[i].opened == opened &&
         observations[i].account == g_source_id) return observations[i].period;
   string path = EXPORT_DIRECTORY + "\\tf-" + g_source_id + "-" + JsonInteger(ticket) + "-" + JsonInteger((long)opened) + ".txt";
   int period = 0;
   if(FileIsExist(path))
   {
      int f = FileOpen(path, FILE_READ | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
      if(f == INVALID_HANDLE) return 0;
      period = (int)StringToInteger(FileReadString(f));
      FileClose(f);
      if(period != PERIOD_H1 && period != PERIOD_H4 && period != PERIOD_D1) period = 0;
   }
   else if(active && fresh && now >= opened && now-opened <= 10 &&
           g_account_key == AccountServer() + "|" + JsonInteger(AccountInfoInteger(ACCOUNT_LOGIN)))
   {
      int current = Period();
      if(OrderSymbol() == Symbol() && (current == PERIOD_H1 || current == PERIOD_H4 || current == PERIOD_D1))
         period = current;
      if(!PublishFile(path, JsonInteger(period))) LogIssue("cannot persist observed chart timeframe");
   }
   else if(active && (!fresh || now < opened)) return 0;
   if(ArrayResize(observations, count+1, 32)==count+1)
   {
      observations[count].ticket=ticket;
      observations[count].opened=opened;
      observations[count].account=g_source_id;
      observations[count].period=period;
   }
   return period;
}

string SelectedOrderJson(const int observed_period)
{
   long ticket = (long)OrderTicket();
   datetime closed = OrderCloseTime();
   if(ticket <= 0 || OrderOpenTime() < 0 || closed < 0)
      g_invalid_number = true;

   string result = "{\"ticket\":" + JsonString(JsonInteger(ticket));
   result += ",\"type\":" + JsonString(OrderTypeName(OrderType()));
   result += ",\"symbol\":" + JsonString(OrderSymbol());
   if(observed_period > 0) result += ",\"observed_period\":" + JsonInteger(observed_period);
   result += ",\"lots\":" + JsonNumber(OrderLots(), 8);
   result += ",\"open_time\":" + JsonInteger((long)OrderOpenTime());
   result += ",\"close_time\":" + JsonInteger((long)closed);
   result += ",\"open_price\":" + JsonNumber(OrderOpenPrice(), 10);
   // A live order has no realized close price, even if MT4 returns a quote here.
   result += ",\"close_price\":" + JsonNumber(closed > 0 ? OrderClosePrice() : 0.0, 10);
   result += ",\"stop_loss\":" + JsonNumber(OrderStopLoss(), 10);
   result += ",\"take_profit\":" + JsonNumber(OrderTakeProfit(), 10);
   result += ",\"profit\":" + JsonNumber(OrderProfit(), 8);
   result += ",\"commission\":" + JsonNumber(OrderCommission(), 8);
   result += ",\"swap\":" + JsonNumber(OrderSwap(), 8);
   result += ",\"comment\":" + JsonString("");
   result += ",\"magic\":" + JsonInteger((long)OrderMagicNumber()) + "}";
   return result;
}

// MT4 does not promise SELECT_BY_POS ordering. Sort the exported rows by ticket.
void SortOrders(long &tickets[], string &rows[], const int left, const int right)
{
   int i = left;
   int j = right;
   long pivot = tickets[left + (right - left) / 2];
   while(i <= j)
   {
      while(i <= right && tickets[i] < pivot) i++;
      while(j >= left && tickets[j] > pivot) j--;
      if(i <= j)
      {
         long saved_ticket = tickets[i];
         tickets[i] = tickets[j];
         tickets[j] = saved_ticket;
         string saved_row = rows[i];
         rows[i] = rows[j];
         rows[j] = saved_row;
         i++;
         j--;
      }
   }
   if(left < j) SortOrders(tickets, rows, left, j);
   if(i < right) SortOrders(tickets, rows, i, right);
}

bool PublishFile(const string destination, const string payload)
{
   string temporary = destination + ".tmp-" + JsonInteger(ChartID());
   ResetLastError();
   int handle = FileOpen(temporary, FILE_WRITE | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(handle == INVALID_HANDLE)
   {
      LogIssue("cannot open snapshot temporary file", GetLastError());
      return false;
   }

   // JsonString escaped every non-ASCII unit. No newlines means TXT does not
   // inject CR characters, so byte count must match the ASCII string length.
   ResetLastError();
   uint written = FileWriteString(handle, payload);
   int write_error = GetLastError();
   ResetLastError();
   FileFlush(handle);
   int flush_error = GetLastError();
   ResetLastError();
   FileClose(handle);
   int close_error = GetLastError();
   if(written != (uint)StringLen(payload) || write_error != 0 || flush_error != 0 || close_error != 0)
   {
      LogIssue("snapshot write incomplete; previous snapshot retained", write_error + flush_error + close_error);
      FileDelete(temporary);
      return false;
   }

   ResetLastError();
   if(!FileMove(temporary, 0, destination, FILE_REWRITE))
   {
      LogIssue("cannot replace snapshot; retrying on next timer", GetLastError());
      FileDelete(temporary);
      return false;
   }
   return true;
}

// Persist one activation boundary per broker/login. Subsequent restarts and
// account switches can catch up, without drawing every pre-upgrade trade.
void StartReview(const datetime server_time)
{
   if(g_review_from > 0) return;
   string file = EXPORT_DIRECTORY + "\\review-from-" + g_source_id + ".txt";
   if(!FileIsExist(file))
   {
      if(PublishFile(file, JsonInteger((long)server_time))) g_review_from = server_time;
      return;
   }
   int handle = FileOpen(file, FILE_READ | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(handle == INVALID_HANDLE) return;
   long saved = StringToInteger(FileReadString(handle));
   FileClose(handle);
   if(saved > 0) g_review_from = (datetime)saved;
   else LogIssue("invalid H1 activation time; review export paused");
}

string RatesJson(const MqlRates &rates[], const int count)
{
   string result = "[";
   for(int i = 0; i < count; i++)
   {
      if(i > 0) result += ",";
      result += "[" + JsonInteger((long)rates[i].time) + "," + JsonNumber(rates[i].open, 10)
         + "," + JsonNumber(rates[i].high, 10) + "," + JsonNumber(rates[i].low, 10)
         + "," + JsonNumber(rates[i].close, 10) + "]";
   }
   return result + "]";
}

// Native bar opens matter: some brokers start H4 at 01:00, not 00:00.
// The last bar exports its start only; its final high/low are future data.
string HigherBars(const ReviewTrade &trade, const ENUM_TIMEFRAMES frame)
{
   MqlRates bars[];
   int n=CopyRates(trade.symbol,frame,trade.time,72,bars);
   if(n<2 || bars[n-1].time>trade.time || trade.time-bars[n-1].time>=PeriodSeconds(frame))
      return "";
   string result=RatesJson(bars,n-1);
   return StringSubstr(result,0,StringLen(result)-1)+",["+JsonInteger((long)bars[n-1].time)+"]]";
}

int reviewAttempts(const long ticket)
{
   int n=ArraySize(retry_ticket);
   for(int i=0;i<n;i++) if(retry_ticket[i]==ticket) return ++retry_count[i];
   if(ArrayResize(retry_count,n+1,16)!=n+1 || ArrayResize(retry_ticket,n+1,16)!=n+1) return 5;
   retry_ticket[n]=ticket;
   retry_count[n]=1;
   return 1;
}

bool ExportBars(const ReviewTrade &trade, const long login, const string server)
{
   string filename = EXPORT_DIRECTORY + "\\h1-" + g_source_id + "-" + JsonInteger(trade.ticket)
      + "-" + JsonInteger((long)trade.time) + ".json";
   if(FileIsExist(filename)) return true;
   datetime hour = (datetime)((long)trade.time / 3600 * 3600);
   datetime minute = (datetime)((long)trade.time / 60 * 60);
   MqlRates hours[], minutes[];
   // CopyRates with a datetime and count ends at the supplied open time.
   // Deliberately exclude the closing hour, even on a much later catch-up.
   datetime last_hour = hour - 1;
   int count = CopyRates(trade.symbol, PERIOD_H1, last_hour, 96, hours);
   if(count < 1 || hours[count-1].time >= hour)
   {
      LogIssue("waiting for broker H1 history for " + trade.symbol, GetLastError());
      return false;
   }
   int n = 0;
   if(minute > hour)
   {
      datetime last_minute = minute - 1;
      n = CopyRates(trade.symbol, PERIOD_M1, hour, last_minute, minutes);
      if(n < 0 || n > 59 || (n > 0 && (minutes[0].time < hour || minutes[n-1].time >= minute)))
      {
         LogIssue("waiting for broker M1 history for " + trade.symbol, GetLastError());
         return false;
      }
   }
   string four=HigherBars(trade,PERIOD_H4);
   string daily=HigherBars(trade,PERIOD_D1);
   datetime start=(datetime)((long)trade.opened / 3600 * 3600);
   if(start < hour-7*86400) start=hour-7*86400;
   MqlRates earlier[];
   int prior=0;
   if(start<hour)
   {
      datetime until=hour-1;
      prior=CopyRates(trade.symbol,PERIOD_M1,start,until,earlier);
   }
   // A cold series may be loading. Retry, but never lose the working H1
   // export because another timeframe is unavailable at the broker.
   if((four=="" || daily=="" || prior<0) && reviewAttempts(trade.ticket)<5) return false;
   if(four=="") four="[]";
   if(daily=="") daily="[]";
   if(prior<0) prior=0;
   string data = "{\"version\":1,\"source\":" + JsonString(g_source_id) + ",\"server\":" + JsonString(server);
   data += ",\"login\":" + JsonString(JsonInteger(login)) + ",\"ticket\":" + JsonString(JsonInteger(trade.ticket));
   data += ",\"symbol\":" + JsonString(trade.symbol) + ",\"digits\":" + JsonInteger((long)MarketInfo(trade.symbol, MODE_DIGITS));
   data += ",\"open_time\":" + JsonInteger((long)trade.opened) + ",\"close_time\":" + JsonInteger((long)trade.time);
   data += ",\"h4\":" + four + ",\"d1\":" + daily + ",\"prior_m1\":" + RatesJson(earlier,prior);
   data += ",\"h1\":" + RatesJson(hours, count) + ",\"m1\":" + RatesJson(minutes, n) + "}";
   if(g_invalid_number || !IsConnected() || AccountInfoInteger(ACCOUNT_LOGIN) != login || AccountServer() != server)
      return false;
   if(!PublishFile(filename, data)) return false;
   Print("MT4JournalBridge: H1 review data ready for ", trade.symbol, ".");
   return true;
}

void ExportReviews(const ReviewTrade &trades[], const long login, const string server)
{
   int count = ArraySize(trades);
   // Limit cold history requests and let other instruments progress on retries.
   int attempts = 0;
   for(int i = 0; i < count && attempts < 3; i++)
   {
      if(g_review_next >= count) g_review_next = 0;
      int pos = g_review_next++;
      string key = JsonInteger(trades[pos].ticket) + "-" + JsonInteger((long)trades[pos].time) + "|";
      if(StringFind(g_review_done, "|" + key) >= 0) continue;
      attempts++;
      if(!IsConnected() || AccountInfoInteger(ACCOUNT_LOGIN) != login || AccountServer() != server) return;
      if(ExportBars(trades[pos], login, server)) g_review_done += key;
   }
}

// Optional read-only planning data. Margin checks are local MT4 estimates for
// the indicated volume at the current quote. Never extrapolate hedged margin.
string FreeAfter(const string sym, const int side, const double lots)
{
   ResetLastError();
   double free_after=AccountFreeMarginCheck(sym,side,lots);
   int err=GetLastError();
   if(err==134) return "\"insufficient\"";
   if(err!=0 || !MathIsValidNumber(free_after)) return "null";
   return JsonNumber(free_after,8);
}

string PlanningData(const bool fresh)
{
   string sym=Symbol();
   double low=MarketInfo(sym,MODE_MINLOT),step=MarketInfo(sym,MODE_LOTSTEP),high=MarketInfo(sym,MODE_MAXLOT);
   datetime tick=(datetime)MarketInfo(sym,MODE_TIME);
   if(!fresh || tick<=0 || tick>TimeCurrent() || TimeCurrent()-tick>30 || low<=0 || step<=0 || high<low) return "null";
   string data="{\"symbol\":"+JsonString(sym);
   data+=",\"tick\":"+JsonInteger(tick);
   data+=",\"bid\":"+JsonNumber(MarketInfo(sym,MODE_BID),10);
   data+=",\"ask\":"+JsonNumber(MarketInfo(sym,MODE_ASK),10);
   data+=",\"balance\":"+JsonNumber(AccountBalance(),8);
   data+=",\"equity\":"+JsonNumber(AccountEquity(),8);
   data+=",\"used\":"+JsonNumber(AccountMargin(),8);
   data+=",\"free\":"+JsonNumber(AccountFreeMargin(),8);
   data+=",\"level\":"+JsonNumber(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL),6);
   data+=",\"stopMode\":"+JsonInteger(AccountStopoutMode());
   data+=",\"stopOut\":"+JsonInteger(AccountStopoutLevel());
   data+=",\"min\":"+JsonNumber(low,8)+",\"step\":"+JsonNumber(step,8)+",\"max\":"+JsonNumber(high,8);
   data+=",\"contract\":"+JsonNumber(MarketInfo(sym,MODE_LOTSIZE),8);
   data+=",\"tickSize\":"+JsonNumber(SymbolInfoDouble(sym,SYMBOL_TRADE_TICK_SIZE),10);
   data+=",\"tickValue\":"+JsonNumber(MarketInfo(sym,MODE_TICKVALUE),10);
   data+=",\"minDistance\":"+JsonNumber(MarketInfo(sym,MODE_STOPLEVEL)*MarketInfo(sym,MODE_POINT),10);
   data+=",\"atr\":"+JsonNumber(iATR(sym,PERIOD_H1,14,1),10);
   data+=",\"margin\":[";
   int steps[15]={0,1,2,3,4,5,6,7,8,9,14,19,29,49,99};
   for(int i=0;i<ArraySize(steps);i++)
   {
      double amount=NormalizeDouble(low+step*steps[i],8);
      if(amount>high+0.00000001) break;
      if(i>0) data+=",";
      data+="["+JsonNumber(amount,8)+","+FreeAfter(sym,OP_BUY,amount)+","+FreeAfter(sym,OP_SELL,amount)+"]";
   }
   ResetLastError();
   return data+"]}";
}

void ScanAndPublish()
{
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   string server = AccountServer();
   if(login <= 0 || StringLen(server) == 0)
   {
      LogIssue("waiting for an identifiable account");
      return;
   }

   string account_key = server + "|" + JsonInteger(login);
   if(account_key != g_account_key)
   {
      ResetAccount(account_key);
      // Let the terminal settle for one timer period after a login change.
      // This is a guard, not a claim that broker history loading is complete.
      return;
   }

   bool connected = IsConnected();
   datetime server_time = TimeCurrent();
   datetime utc_time = TimeGMT();
   uint now_tick = GetTickCount();
   if(server_time <= 0 || utc_time <= 0)
   {
      LogIssue("waiting for usable terminal clocks");
      return;
   }

   // A static last-quote time cannot establish a current UTC offset. Only use
   // an observed quote-time advance, while connected and still recent.
   if(g_observed_server_time > 0 && server_time != g_observed_server_time)
   {
      g_server_advance_tick = now_tick;
      g_has_server_advance = true;
   }
   g_observed_server_time = server_time;
   bool offset_available = connected && g_has_server_advance &&
      (uint)(now_tick - g_server_advance_tick) <= OFFSET_FRESH_MILLISECONDS;
   string offset_json = "null";
   if(offset_available)
      offset_json = JsonInteger((long)MathRound(((double)server_time - (double)utc_time) / 60.0));

   if(ExportReviewH1 && connected && offset_available) StartReview(server_time);

   int active_total = OrdersTotal();
   int loaded_total = OrdersHistoryTotal();
   if(active_total < 0 || loaded_total < 0)
   {
      LogIssue("invalid terminal order counts");
      return;
   }
   long capacity_long = (long)active_total + (long)loaded_total;
   if(capacity_long > 2147483647)
   {
      LogIssue("terminal order count exceeds array capacity");
      return;
   }
   int capacity = (int)capacity_long;
   long tickets[];
   string rows[];
   if(ArrayResize(tickets, capacity) != capacity || ArrayResize(rows, capacity) != capacity)
   {
      LogIssue("cannot allocate order snapshot");
      return;
   }

   g_invalid_number = false;
   g_unknown_order_type = false;
   int count = 0;
   int exported_history = 0;
   ReviewTrade recent_closes[];
   datetime earliest_close = 0;
   bool history_missing_close = false;
   long cutoff = (long)server_time - ((long)HistoryLookbackDays * 86400);
   if(cutoff < 0) cutoff = 0;

   for(int i = 0; i < active_total; i++)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         LogIssue("active order set changed during scan", GetLastError());
         return;
      }
      // A close while scanning must be reconciled in the following full scan.
      if(OrderCloseTime() > 0)
      {
         LogIssue("active order closed during scan");
         return;
      }
      tickets[count] = (long)OrderTicket();
      rows[count] = SelectedOrderJson(ObservedPeriod(true,server_time,offset_available));
      count++;
   }

   for(int i = 0; i < loaded_total; i++)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY))
      {
         LogIssue("loaded history changed during scan", GetLastError());
         return;
      }
      datetime closed = OrderCloseTime();
      if(closed <= 0)
      {
         history_missing_close = true;
         continue;
      }
      if(earliest_close == 0 || closed < earliest_close) earliest_close = closed;
      if((long)closed < cutoff) continue;
      tickets[count] = (long)OrderTicket();
      rows[count] = SelectedOrderJson(ObservedPeriod(false,server_time,offset_available));
      count++;
      exported_history++;
      int type = OrderType();
      if(ExportReviewH1 && connected && (type == OP_BUY || type == OP_SELL) &&
         g_review_from > 0 && closed > g_review_from && closed <= server_time)
      {
         int recent_count = ArraySize(recent_closes);
         if(ArrayResize(recent_closes, recent_count + 1, 16) == recent_count + 1)
         {
            recent_closes[recent_count].ticket = (long)OrderTicket();
            recent_closes[recent_count].time = closed;
            recent_closes[recent_count].symbol = OrderSymbol();
            recent_closes[recent_count].opened = OrderOpenTime();
         }
      }
   }

   // Account switching can occur independently of this timer. Never publish
   // mixed accounts or a count-changing scan as a complete snapshot.
   if(AccountInfoInteger(ACCOUNT_LOGIN) != login || AccountServer() != server ||
      OrdersTotal() != active_total || OrdersHistoryTotal() != loaded_total ||
      IsConnected() != connected)
   {
      LogIssue("account or terminal order set changed; retrying scan");
      return;
   }
   if(g_invalid_number)
   {
      LogIssue("invalid numeric order data; previous snapshot retained");
      return;
   }
   if(count > 1) SortOrders(tickets, rows, 0, count - 1);

   string orders_json = "[";
   for(int i = 0; i < count; i++)
   {
      if(i > 0)
      {
         if(tickets[i] == tickets[i - 1])
         {
            LogIssue("duplicate order during reconciliation; retrying scan");
            return;
         }
         orders_json += ",";
      }
      orders_json += rows[i];
   }
   orders_json += "]";
   string warnings = "[\"history_loaded_scope_only\",\"stop_loss_is_observed\",\"server_time_is_last_quote\",\"server_utc_offset_is_observed\"]";
   // Append inside the closing bracket; all warning values are stable codes.
   string extra_warnings = "";
   if(!connected) extra_warnings += ",\"terminal_disconnected\"";
   if(!offset_available) extra_warnings += ",\"server_utc_offset_unavailable\"";
   if(loaded_total == 0) extra_warnings += ",\"loaded_history_empty\"";
   if(earliest_close > 0 && (long)earliest_close > cutoff)
      extra_warnings += ",\"loaded_history_does_not_reach_lookback\"";
   if(history_missing_close) extra_warnings += ",\"history_row_without_close_time\"";
   if(g_unknown_order_type) extra_warnings += ",\"unknown_order_type\"";
   warnings = StringSubstr(warnings, 0, StringLen(warnings) - 1) + extra_warnings + "]";

   string source = "{\"id\":" + JsonString(g_source_id);
   source += ",\"terminal_id\":" + JsonString(g_terminal_id);
   source += ",\"login\":" + JsonString(JsonInteger(login));
   source += ",\"server\":" + JsonString(server);
   source += ",\"broker\":" + JsonString(AccountCompany());
   source += ",\"account_type\":" + JsonString(AccountTypeName(AccountInfoInteger(ACCOUNT_TRADE_MODE)));
   source += ",\"currency\":" + JsonString(AccountCurrency());

   string review_status = !ExportReviewH1 ? "off" : (g_review_from > 0 ? "ready" : "waiting");
   source += ",\"replay_version\":2";
   source += ",\"review_h1\":" + JsonString(review_status) + "}";

   string history = "{\"lookback_days\":" + JsonInteger(HistoryLookbackDays);
   history += ",\"loaded_count\":" + JsonInteger(loaded_total);
   history += ",\"exported_count\":" + JsonInteger(exported_history);
   history += ",\"earliest_close_time\":" + JsonInteger((long)earliest_close) + "}";

   // Compare deterministic content, not the capture/server clocks themselves.
   // This avoids write-on-every-timer when only time passes.
   string state = "\"source\":" + source + ",\"connected\":" + JsonBool(connected);
   state += ",\"server_utc_offset_minutes\":" + offset_json;
   state += ",\"history\":" + history + ",\"orders\":" + orders_json + ",\"warnings\":" + warnings;
   string planning = PlanningData(connected && offset_available);
   if(g_invalid_number) { planning = "null"; g_invalid_number = false; }
   state += ",\"planning\":" + planning;
   uint elapsed = (uint)(now_tick - g_last_write_tick);
   // Check one timer period early so ordinary 2-second scheduling yields a
   // heartbeat within about 15 seconds (normally 14), rather than at 16.
   bool heartbeat_due = !g_has_written || elapsed + (uint)(TIMER_SECONDS * 1000) >= HEARTBEAT_MILLISECONDS;
   if(g_has_written && state == g_last_state && !heartbeat_due)
   {
      ExportReviews(recent_closes, login, server);
      return;
   }

   // Recheck identity immediately before writing after JSON construction too.
   if(AccountInfoInteger(ACCOUNT_LOGIN) != login || AccountServer() != server)
      return;
   string payload = "{\"schema_version\":1,\"complete\":true,\"captured_at_utc\":" + JsonInteger((long)utc_time);
   payload += ",\"server_time\":" + JsonInteger((long)server_time) + "," + state + "}";
   if(PublishFile(EXPORT_DIRECTORY + "\\mt4-journal-" + g_source_id + ".json", payload))
   {
      g_last_state = state;
      g_last_write_tick = GetTickCount();
      g_has_written = true;
      ExportReviews(recent_closes, login, server);
   }
}

int OnInit()
{
   if(HistoryLookbackDays < 1 || HistoryLookbackDays > 36500)
   {
      Print("MT4JournalBridge: HistoryLookbackDays must be between 1 and 36500.");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(IsTesting())
   {
      Print("MT4JournalBridge: strategy tester export is disabled.");
      return INIT_FAILED;
   }
   string terminal_path = TerminalInfoString(TERMINAL_DATA_PATH);
   if(StringLen(terminal_path) == 0)
   {
      Print("MT4JournalBridge: terminal data directory is unavailable.");
      return INIT_FAILED;
   }
   g_terminal_id = StableId(terminal_path);
   Print("MT4JournalBridge 1.04: H1/H4/D1 replay ", ExportReviewH1 ? "enabled." : "disabled.");
   if(!EventSetTimer(TIMER_SECONDS))
   {
      LogIssue("cannot start two-second timer", GetLastError());
      return INIT_FAILED;
   }
   ScanAndPublish();
   return INIT_SUCCEEDED;
}

void OnTimer()
{
   ScanAndPublish();
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   // Do not publish from deinitialization: account/terminal may already change.
   // The reader must detect stopped terminals by the heartbeat capture time.
}
