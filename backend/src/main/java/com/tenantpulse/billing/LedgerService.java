package com.tenantpulse.billing;

import com.tenantpulse.billing.AccountRepository.Account;
import com.tenantpulse.tenancy.TenantTx;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

@Service
public class LedgerService {

    private static final String INSERT_ENTRY =
            "INSERT INTO journal_entries (tenant_id, entry_type) VALUES (?, ?) RETURNING id";

    private final TenantTx tenantTx;
    private final JdbcClient jdbcClient;
    private final AccountRepository accountRepository;

    public LedgerService(TenantTx tenantTx, JdbcClient jdbcClient, AccountRepository accountRepository) {
        this.tenantTx = tenantTx;
        this.jdbcClient = jdbcClient;
        this.accountRepository = accountRepository;
    }

    /** Standalone posting: owns a TenantTx, which joins cleanly when one is already active. */
    public UUID post(UUID tenantId, String entryType, List<Line> lines) {
        return tenantTx.inTenantTx(tenantId, jdbc -> {
            Validated validated = validate(tenantId, entryType, lines, jdbc);
            return insert(jdbc, tenantId, entryType, validated);
        });
    }

    /** Posting for callers (e.g. P4-T3 invoice generation) that already own a TenantTx. */
    public UUID postInCurrentTx(UUID tenantId, String entryType, List<Line> lines) {
        Validated validated = validate(tenantId, entryType, lines, jdbcClient);
        return insert(jdbcClient, tenantId, entryType, validated);
    }

    private Validated validate(UUID tenantId, String entryType, List<Line> lines, JdbcClient jdbc) {
        if (tenantId == null || entryType == null || entryType.isBlank()) {
            throw new IllegalArgumentException("tenantId and entryType are required");
        }
        if (lines == null || lines.size() < 2) {
            throw new IllegalArgumentException("at least two ledger lines are required");
        }

        long debitTotal = 0L;
        long creditTotal = 0L;
        List<UUID> accountIds = new ArrayList<>(lines.size());
        for (Line line : lines) {
            if (line == null || line.accountId() == null) {
                throw new IllegalArgumentException("every line requires an account_id");
            }
            long debit = line.debitMinor();
            long credit = line.creditMinor();
            if (debit < 0 || credit < 0) {
                throw new IllegalArgumentException("amounts must be non-negative");
            }
            if (!((debit > 0 && credit == 0) || (credit > 0 && debit == 0))) {
                throw new IllegalArgumentException("each line must be strictly one-sided and positive");
            }
            debitTotal = Math.addExact(debitTotal, debit);
            creditTotal = Math.addExact(creditTotal, credit);
            accountIds.add(line.accountId());
        }
        if (debitTotal != creditTotal || debitTotal <= 0) {
            throw new IllegalArgumentException("debits must equal credits and be positive");
        }

        List<UUID> distinctIds = new ArrayList<>(new HashSet<>(accountIds));
        List<Account> accounts = accountRepository.findByIds(tenantId, distinctIds);
        if (accounts.size() != distinctIds.size()) {
            throw new IllegalArgumentException("account_id does not belong to this tenant");
        }
        for (Account account : accounts) {
            if (!tenantId.equals(account.tenantId())) {
                throw new IllegalArgumentException("account_id does not belong to this tenant");
            }
        }
        return new Validated(lines, debitTotal, creditTotal);
    }

    private UUID insert(JdbcClient jdbc, UUID tenantId, String entryType, Validated validated) {
        UUID entryId = jdbc.sql(INSERT_ENTRY)
                .param(tenantId)
                .param(entryType)
                .query((rs, rowNum) -> rs.getObject("id", UUID.class))
                .single();

        List<Line> lines = validated.lines();
        StringBuilder sql = new StringBuilder(
                "INSERT INTO ledger_lines (tenant_id, entry_id, account_id, debit_minor, credit_minor) VALUES ");
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) {
                sql.append(", ");
            }
            sql.append("(?, ?, ?, ?, ?)");
        }
        Object[] params = new Object[lines.size() * 5];
        int index = 0;
        for (Line line : lines) {
            params[index++] = tenantId;
            params[index++] = entryId;
            params[index++] = line.accountId();
            params[index++] = line.debitMinor();
            params[index++] = line.creditMinor();
        }
        jdbc.sql(sql.toString()).params(params).update();
        return entryId;
    }

    public record Line(UUID accountId, long debitMinor, long creditMinor) {
    }

    private record Validated(List<Line> lines, long debitTotal, long creditTotal) {
    }
}
